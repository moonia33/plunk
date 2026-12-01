import {describe, expect, it, vi, beforeEach} from 'vitest';
import {EmailSourceType} from '@plunk/db';
import {ConversionService} from '../ConversionService';
import {factories, getPrismaClient} from '../../../../../test/helpers';

vi.mock('../../database/redis', () => ({
  redis: {
    defineCommand: vi.fn(),
    get: vi.fn(async () => null),
    setex: vi.fn(async () => 'OK'),
    del: vi.fn(async () => 1),
  },
}));

const DAY = 24 * 60 * 60 * 1000;
const order = (id: number, total: number, couponCode?: string) => ({
  order: {value: {id, total, currency: 'EUR', couponCode}, persistent: false},
});

describe('ConversionService', () => {
  const prisma = getPrismaClient();
  let projectId: string;
  let contactId: string;

  beforeEach(async () => {
    const {project} = await factories.createUserWithProject();
    projectId = project.id;
    contactId = (await factories.createContact({projectId})).id;
  });

  async function click(sourceType: EmailSourceType, at: Date, recipientOverride?: string) {
    const campaign = sourceType === EmailSourceType.CAMPAIGN ? await factories.createCampaign({projectId}) : null;
    const email = await factories.createEmail({
      projectId,
      contactId,
      sourceType,
      campaignId: campaign?.id ?? null,
    });
    if (recipientOverride) {
      await prisma.email.update({where: {id: email.id}, data: {headers: {'X-Plunk-Recipient-Override': recipientOverride}}});
    }
    await prisma.event.create({data: {projectId, contactId, emailId: email.id, name: 'email.click', createdAt: at}});
    return {email, campaign};
  }

  it('parses wrapped and plain order payloads', () => {
    expect(ConversionService.parseOrder(order(11, 25.5))).toEqual({orderId: '11', total: 25.5, currency: 'EUR', couponCodes: []});
    expect(ConversionService.parseOrder({order: {id: 'A1', total: '10', couponCode: 'BZ-AAAA1111, X1'}})).toEqual({
      orderId: 'A1',
      total: 10,
      currency: null,
      couponCodes: ['BZ-AAAA1111'],
    });
    expect(ConversionService.parseOrder({order: {total: 10}})).toBeNull();
    expect(ConversionService.parseOrder({})).toBeNull();
  });

  it('credits the last marketing click within the window', async () => {
    const now = new Date();
    await click(EmailSourceType.CAMPAIGN, new Date(now.getTime() - 3 * DAY));
    const {campaign} = await click(EmailSourceType.CAMPAIGN, new Date(now.getTime() - DAY));

    await ConversionService.onEvent(projectId, 'order.placed', contactId, order(1, 40), now);

    const conversion = await prisma.conversion.findFirstOrThrow({where: {projectId}});
    expect(conversion.campaignId).toBe(campaign!.id);
    expect(Number(conversion.total)).toBe(40);
  });

  it('ignores transactional emails, custom recipients and clicks outside the window', async () => {
    const now = new Date();
    await click(EmailSourceType.TRANSACTIONAL, new Date(now.getTime() - DAY));
    await click(EmailSourceType.WORKFLOW, new Date(now.getTime() - DAY), 'owner@example.com');
    await click(EmailSourceType.CAMPAIGN, new Date(now.getTime() - 6 * DAY));

    await ConversionService.onEvent(projectId, 'order.placed', contactId, order(2, 15), now);

    const conversion = await prisma.conversion.findFirstOrThrow({where: {projectId}});
    expect(conversion.emailId).toBeNull();
  });

  it('credits the email that carried the coupon code, ahead of a later click', async () => {
    const now = new Date();
    const campaign = await factories.createCampaign({projectId});
    const couponEmail = await factories.createEmail({
      projectId,
      contactId,
      sourceType: EmailSourceType.WORKFLOW,
      body: '<p>Jūsų kodas: BZ-TEST1234</p>',
      sentAt: new Date(now.getTime() - 10 * DAY),
    });
    await click(EmailSourceType.CAMPAIGN, new Date(now.getTime() - DAY));

    await ConversionService.onEvent(projectId, 'order.placed', contactId, order(4, 30, 'BZ-TEST1234'), now);

    const conversion = await prisma.conversion.findFirstOrThrow({where: {projectId}});
    expect(conversion.emailId).toBe(couponEmail.id);
    expect(conversion.clickedAt).toBeNull();
    expect(campaign.id).toBeDefined();
  });

  it('matches the whole coupon code only', async () => {
    const now = new Date();
    const offered = await factories.createEmail({
      projectId,
      contactId,
      sourceType: EmailSourceType.WORKFLOW,
      body: '<p>Kodas: <b>WELCOME</b></p>',
      sentAt: new Date(now.getTime() - 5 * DAY),
    });
    await factories.createEmail({
      projectId,
      contactId,
      sourceType: EmailSourceType.WORKFLOW,
      body: '<p>Kodas: WELCOME10</p>',
      sentAt: new Date(now.getTime() - DAY),
    });

    await ConversionService.onEvent(projectId, 'order.placed', contactId, order(5, 12, 'WELCOME'), now);

    const conversion = await prisma.conversion.findFirstOrThrow({where: {projectId}});
    expect(conversion.emailId).toBe(offered.id);
  });

  it('keeps the first record and marks cancellations once', async () => {
    const now = new Date();
    await ConversionService.onEvent(projectId, 'order.placed', contactId, order(3, 20), now);
    await ConversionService.onEvent(projectId, 'order.placed', contactId, order(3, 99), now);
    await ConversionService.onEvent(projectId, 'order.cancelled', contactId, order(3, 20), now);
    await ConversionService.onEvent(projectId, 'order.refunded', contactId, order(3, 20), now);

    const rows = await prisma.conversion.findMany({where: {projectId}});
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.total)).toBe(20);
    expect(rows[0]!.status).toBe('CANCELLED');

    const revenue = await ConversionService.getRevenue({projectId, from: new Date(now.getTime() - DAY), to: new Date(now.getTime() + DAY)});
    expect(revenue.current.total).toEqual({orders: 1, revenue: 20, lostOrders: 1, lostRevenue: 20});
    expect(revenue.current.email.orders).toBe(0);
  });
});
