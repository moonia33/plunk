import {ConversionStatus, Prisma} from '@plunk/db';
import type {AnalyticsRevenue, AnalyticsRevenuePeriod, AnalyticsRevenueSource, RevenueFigures, SourceRevenue} from '@plunk/types';

import {prisma} from '../database/prisma.js';
import {redis} from '../database/redis.js';
import {Keys} from './keys.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_TTL = 300;
const SOURCES_LIMIT = 20;
/** How far back an email that delivered the order's coupon code still gets credit */
const COUPON_LOOKBACK_DAYS = 30;
/** Shorter codes are too likely to appear in an unrelated email */
const MIN_COUPON_LENGTH = 5;

/** Order events and the status each one sets; `order.placed` records the order itself */
export const ORDER_PLACED_EVENT = 'order.placed';
const STATUS_EVENTS: Record<string, ConversionStatus> = {
  'order.cancelled': ConversionStatus.CANCELLED,
  'order.refunded': ConversionStatus.REFUNDED,
};

export interface ParsedOrder {
  orderId: string;
  total: number;
  currency: string | null;
  couponCodes: string[];
}

interface Attribution {
  emailId: string;
  campaignId: string | null;
  workflowId: string | null;
  /** Null when credited through the coupon code rather than a click */
  clickedAt: Date | null;
}

interface FiguresRow {
  orders: bigint;
  revenue: Prisma.Decimal | null;
  lost_orders: bigint;
  lost_revenue: Prisma.Decimal | null;
}

export interface RevenueQuery {
  projectId: string;
  from: Date;
  to: Date;
}

/**
 * Conversion Service
 *
 * Records shop orders from tracked `order.*` events and credits each one to a marketing email
 * of the contact: the latest one that carried a coupon code used in the order (within
 * COUPON_LOOKBACK_DAYS), else the last one clicked within the project's attribution window.
 * Many buyers copy the code without clicking, so the code is the stronger signal.
 * Transactional emails, such as a double opt-in confirmation, never get credit.
 *
 * The order payload may be `{order: {value: {...}}}` (a non-persistent event field, as the
 * PrestaShop module sends it) or `{order: {...}}`; it needs `id` and `total`, and may carry
 * `couponCode` (one code or several separated by commas).
 */
export class ConversionService {
  public static parseOrder(data: Record<string, unknown> | undefined): ParsedOrder | null {
    const raw = data?.order;
    if (!raw || typeof raw !== 'object') return null;
    const wrapped = raw as Record<string, unknown>;
    const order = (
      wrapped.value && typeof wrapped.value === 'object' ? wrapped.value : wrapped
    ) as Record<string, unknown>;

    const id = order.id ?? order.reference;
    if ((typeof id !== 'string' && typeof id !== 'number') || String(id) === '') return null;
    const total = Number(order.total);
    if (!Number.isFinite(total) || total < 0) return null;

    const couponCodes =
      typeof order.couponCode === 'string'
        ? order.couponCode
            .split(/[\s,;]+/)
            .map(code => code.trim())
            .filter(code => code.length >= MIN_COUPON_LENGTH)
        : [];

    return {
      orderId: String(id),
      total: Math.round(total * 100) / 100,
      currency: typeof order.currency === 'string' && order.currency ? order.currency.toUpperCase() : null,
      couponCodes,
    };
  }

  public static async onEvent(
    projectId: string,
    eventName: string,
    contactId: string | undefined,
    data: Record<string, unknown> | undefined,
    at: Date,
    reattribute = false,
  ): Promise<void> {
    if (eventName !== ORDER_PLACED_EVENT && !(eventName in STATUS_EVENTS)) return;
    const order = this.parseOrder(data);
    if (!order) return;

    if (eventName === ORDER_PLACED_EVENT) {
      await this.recordOrder(projectId, contactId ?? null, order, at, reattribute);
      return;
    }

    // Only the first change counts: a refund after a cancellation is the same lost order
    await prisma.conversion.updateMany({
      where: {projectId, orderId: order.orderId, status: ConversionStatus.PLACED},
      data: {status: STATUS_EVENTS[eventName], statusAt: at},
    });
  }

  /**
   * Idempotent per order: a repeated `order.placed` keeps the first record. With
   * `reattribute`, an existing record is re-credited as of its recorded order time (backfill
   * after a rule change); amount, status and time stay as recorded, and a record is never
   * stripped of its credit, since older email bodies may have been cleared since.
   */
  public static async recordOrder(
    projectId: string,
    contactId: string | null,
    order: ParsedOrder,
    orderedAt: Date,
    reattribute = false,
  ): Promise<void> {
    const project = await prisma.project.findUnique({
      where: {id: projectId},
      select: {attributionWindowDays: true},
    });
    if (!project) return;

    const existing = reattribute
      ? await prisma.conversion.findUnique({
          where: {projectId_orderId: {projectId, orderId: order.orderId}},
          select: {orderedAt: true},
        })
      : null;
    const at = existing?.orderedAt ?? orderedAt;

    const attribution = contactId
      ? ((await this.couponEmail(projectId, contactId, at, order.couponCodes)) ??
        (await this.lastMarketingClick(projectId, contactId, at, project.attributionWindowDays)))
      : null;

    if (existing && attribution) {
      await prisma.conversion.updateMany({
        where: {projectId, orderId: order.orderId},
        data: {
          emailId: attribution?.emailId ?? null,
          campaignId: attribution?.campaignId ?? null,
          workflowId: attribution?.workflowId ?? null,
          clickedAt: attribution?.clickedAt ?? null,
        },
      });
    }

    await prisma.conversion.createMany({
      data: [
        {
          projectId,
          contactId,
          orderId: order.orderId,
          total: order.total,
          currency: order.currency,
          orderedAt,
          emailId: attribution?.emailId ?? null,
          campaignId: attribution?.campaignId ?? null,
          workflowId: attribution?.workflowId ?? null,
          clickedAt: attribution?.clickedAt ?? null,
        },
      ],
      skipDuplicates: true,
    });
  }

  /**
   * The contact's latest marketing email, sent within COUPON_LOOKBACK_DAYS before the order,
   * whose body contains one of the order's coupon codes as a whole code. Scans only the contact's emails
   * (emails "contactId" index); bodies are kept for 90 days, longer than the lookback.
   */
  public static async couponEmail(
    projectId: string,
    contactId: string,
    orderedAt: Date,
    codes: string[],
  ): Promise<Attribution | null> {
    if (codes.length === 0) return null;
    const since = new Date(orderedAt.getTime() - COUPON_LOOKBACK_DAYS * DAY_MS);
    // Whole-code match: `WELCOME` must not match an email that only offers `WELCOME10`
    const patterns = codes.map(code => `(^|[^A-Za-z0-9_-])${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_-])`);
    const rows = await prisma.$queryRaw<Attribution[]>`
      SELECT em.id AS "emailId", em."campaignId" AS "campaignId", we."workflowId" AS "workflowId",
             NULL::timestamp AS "clickedAt"
      FROM emails em
      LEFT JOIN workflow_executions we ON we.id = em."workflowExecutionId"
      WHERE em."contactId" = ${contactId}
        AND em."projectId" = ${projectId}
        AND em."sourceType" IN ('CAMPAIGN', 'WORKFLOW')
        AND em.headers->>'X-Plunk-Recipient-Override' IS NULL
        AND em."sentAt" > ${since}
        AND em."sentAt" <= ${orderedAt}
        AND em.body ~ ANY (${patterns}::text[])
      ORDER BY em."sentAt" DESC
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  /**
   * The contact's latest click on a marketing email, in (orderedAt - window, orderedAt].
   * The email's sourceType is its send-time classification (a workflow email with a
   * transactional template is sent as TRANSACTIONAL). Emails sent to a custom workflow
   * recipient are skipped: someone else clicked them. Served by the events
   * ("contactId", "name", "createdAt") index.
   */
  public static async lastMarketingClick(
    projectId: string,
    contactId: string,
    orderedAt: Date,
    windowDays: number,
  ): Promise<Attribution | null> {
    const since = new Date(orderedAt.getTime() - windowDays * DAY_MS);
    const rows = await prisma.$queryRaw<
      {emailId: string; campaignId: string | null; workflowId: string | null; clickedAt: Date}[]
    >`
      SELECT ev."emailId" AS "emailId", em."campaignId" AS "campaignId", we."workflowId" AS "workflowId",
             ev."createdAt" AS "clickedAt"
      FROM events ev
      JOIN emails em ON em.id = ev."emailId"
      LEFT JOIN workflow_executions we ON we.id = em."workflowExecutionId"
      WHERE ev."contactId" = ${contactId}
        AND ev.name = 'email.click'
        AND ev."createdAt" > ${since}
        AND ev."createdAt" <= ${orderedAt}
        AND em."projectId" = ${projectId}
        AND em."sourceType" IN ('CAMPAIGN', 'WORKFLOW')
        AND em.headers->>'X-Plunk-Recipient-Override' IS NULL
      ORDER BY ev."createdAt" DESC
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  // ===========================================================================
  // REPORTING
  // ===========================================================================

  /** Dashboard figures for the period and the one of equal length before it */
  public static async getRevenue(query: RevenueQuery): Promise<AnalyticsRevenue> {
    const key = Keys.Analytics.query(query.projectId, 'revenue', `${query.from.toISOString()}:${query.to.toISOString()}`);
    const hit = await redis.get(key);
    if (hit) return JSON.parse(hit) as AnalyticsRevenue;

    const length = query.to.getTime() - query.from.getTime();
    const elapsed = Math.min(query.to.getTime(), Date.now()) - query.from.getTime();
    const previousFrom = new Date(query.from.getTime() - length);
    const previous = {...query, from: previousFrom, to: new Date(previousFrom.getTime() + Math.max(elapsed, 0))};

    const [project, currency] = await Promise.all([
      prisma.project.findUnique({where: {id: query.projectId}, select: {attributionWindowDays: true}}),
      this.mainCurrency(query.projectId),
    ]);

    const [current, before, sources] = await Promise.all([
      this.period(query, currency),
      this.period(previous, currency),
      this.sources(query, currency),
    ]);

    const value: AnalyticsRevenue = {
      currency,
      attributionWindowDays: project?.attributionWindowDays ?? 5,
      current,
      previous: before,
      sources,
    };
    await redis.setex(key, CACHE_TTL, JSON.stringify(value));
    return value;
  }

  /** All-time figures for one campaign or workflow */
  public static async getSourceRevenue(
    projectId: string,
    source: {campaignId: string} | {workflowId: string},
  ): Promise<SourceRevenue> {
    const project = await prisma.project.findUnique({where: {id: projectId}, select: {attributionWindowDays: true}});
    const bySource =
      'campaignId' in source
        ? Prisma.sql`"campaignId" = ${source.campaignId}`
        : Prisma.sql`"workflowId" = ${source.workflowId}`;

    // All time, in the currency most of the source's orders were placed in
    const [row] = await prisma.$queryRaw<(FiguresRow & {currency: string | null})[]>`
      SELECT currency, ${figuresSql}
      FROM conversions
      WHERE ${bySource} AND "projectId" = ${projectId}
      GROUP BY currency
      ORDER BY count(*) DESC
      LIMIT 1
    `;
    return {
      currency: row?.currency ?? null,
      attributionWindowDays: project?.attributionWindowDays ?? 5,
      ...toFigures(row),
    };
  }

  private static async mainCurrency(projectId: string): Promise<string | null> {
    const rows = await prisma.$queryRaw<{currency: string | null}[]>`
      SELECT currency FROM conversions
      WHERE "projectId" = ${projectId} AND "orderedAt" > ${new Date(Date.now() - 90 * DAY_MS)}
      GROUP BY currency ORDER BY count(*) DESC LIMIT 1
    `;
    return rows[0]?.currency ?? null;
  }

  private static async period(query: RevenueQuery, currency: string | null): Promise<AnalyticsRevenuePeriod> {
    const [rows, sent] = await Promise.all([
      prisma.$queryRaw<(FiguresRow & {attributed: boolean})[]>`
        SELECT ("emailId" IS NOT NULL) AS attributed, ${figuresSql}
        FROM conversions
        WHERE "projectId" = ${query.projectId}
          AND "orderedAt" >= ${query.from} AND "orderedAt" < ${query.to}
          AND ${currencySql(currency)}
        GROUP BY 1
      `,
      prisma.email.count({
        where: {
          projectId: query.projectId,
          sourceType: {in: ['CAMPAIGN', 'WORKFLOW']},
          createdAt: {gte: query.from, lt: query.to},
          sentAt: {not: null},
        },
      }),
    ]);

    const email = toFigures(rows.find(r => r.attributed));
    const other = toFigures(rows.find(r => !r.attributed));
    return {
      total: {
        orders: email.orders + other.orders,
        revenue: round(email.revenue + other.revenue),
        lostOrders: email.lostOrders + other.lostOrders,
        lostRevenue: round(email.lostRevenue + other.lostRevenue),
      },
      email,
      marketingEmailsSent: sent,
    };
  }

  private static async sources(query: RevenueQuery, currency: string | null): Promise<AnalyticsRevenueSource[]> {
    const rows = await prisma.$queryRaw<(FiguresRow & {campaignId: string | null; workflowId: string | null})[]>`
      SELECT "campaignId" AS "campaignId", "workflowId" AS "workflowId", ${figuresSql}
      FROM conversions
      WHERE "projectId" = ${query.projectId}
        AND "orderedAt" >= ${query.from} AND "orderedAt" < ${query.to}
        AND "emailId" IS NOT NULL
        AND ${currencySql(currency)}
      GROUP BY 1, 2
      ORDER BY sum(total) DESC
      LIMIT ${SOURCES_LIMIT}
    `;

    const campaignIds = rows.flatMap(r => (r.campaignId ? [r.campaignId] : []));
    const workflowIds = rows.flatMap(r => (!r.campaignId && r.workflowId ? [r.workflowId] : []));
    const [campaigns, workflows] = await Promise.all([
      campaignIds.length
        ? prisma.campaign.findMany({where: {id: {in: campaignIds}}, select: {id: true, name: true}})
        : [],
      workflowIds.length
        ? prisma.workflow.findMany({where: {id: {in: workflowIds}}, select: {id: true, name: true}})
        : [],
    ]);
    const names = new Map([...campaigns, ...workflows].map(r => [r.id, r.name]));

    return rows.flatMap((r): AnalyticsRevenueSource[] => {
      if (r.campaignId) {
        return [{kind: 'campaign', id: r.campaignId, name: names.get(r.campaignId) ?? 'Deleted campaign', ...toFigures(r)}];
      }
      if (r.workflowId) {
        return [{kind: 'workflow', id: r.workflowId, name: names.get(r.workflowId) ?? 'Deleted workflow', ...toFigures(r)}];
      }
      return [];
    });
  }

  // ===========================================================================
  // BACKFILL
  // ===========================================================================

  /**
   * Records past orders from stored `order.*` events, oldest first, in batches. Safe to run
   * again: existing orders are skipped (or, with `reattribute`, re-credited under the current
   * rules) and status changes only apply to placed orders.
   */
  public static async backfill(
    projectId?: string,
    reattribute = false,
    batchSize = 500,
  ): Promise<{orders: number; statusChanges: number}> {
    let orders = 0;
    let statusChanges = 0;
    const names = [ORDER_PLACED_EVENT, ...Object.keys(STATUS_EVENTS)];

    for (const name of names) {
      let cursor: {createdAt: Date; id: string} | null = null;
      for (;;) {
        const events: {id: string; projectId: string; contactId: string | null; data: Prisma.JsonValue; createdAt: Date}[] =
          await prisma.event.findMany({
            where: {
              name,
              ...(projectId ? {projectId} : {}),
              ...(cursor
                ? {OR: [{createdAt: {gt: cursor.createdAt}}, {createdAt: cursor.createdAt, id: {gt: cursor.id}}]}
                : {}),
            },
            orderBy: [{createdAt: 'asc'}, {id: 'asc'}],
            take: batchSize,
            select: {id: true, projectId: true, contactId: true, data: true, createdAt: true},
          });
        if (events.length === 0) break;

        for (const event of events) {
          await this.onEvent(
            event.projectId,
            name,
            event.contactId ?? undefined,
            (event.data ?? undefined) as Record<string, unknown> | undefined,
            event.createdAt,
            reattribute,
          );
          if (name === ORDER_PLACED_EVENT) orders++;
          else statusChanges++;
        }
        const last = events[events.length - 1]!;
        cursor = {createdAt: last.createdAt, id: last.id};
      }
    }
    return {orders, statusChanges};
  }
}

const figuresSql = Prisma.sql`
  count(*) AS orders,
  sum(total) AS revenue,
  count(*) FILTER (WHERE status <> 'PLACED') AS lost_orders,
  sum(total) FILTER (WHERE status <> 'PLACED') AS lost_revenue
`;

function currencySql(currency: string | null): Prisma.Sql {
  return currency === null ? Prisma.sql`currency IS NULL` : Prisma.sql`currency = ${currency}`;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function toFigures(row: FiguresRow | undefined): RevenueFigures {
  return {
    orders: Number(row?.orders ?? 0),
    revenue: round(Number(row?.revenue ?? 0)),
    lostOrders: Number(row?.lost_orders ?? 0),
    lostRevenue: round(Number(row?.lost_revenue ?? 0)),
  };
}
