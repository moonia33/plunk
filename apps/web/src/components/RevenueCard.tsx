import {Badge, Card, CardContent, CardDescription, CardHeader, CardTitle} from '@plunk/ui';
import type {AnalyticsRevenue, RevenueFigures, SourceRevenue} from '@plunk/types';
import Link from 'next/link';
import useSWR from 'swr';

export function formatMoney(value: number, currency: string | null): string {
  if (!currency) return value.toLocaleString(undefined, {maximumFractionDigits: 2});
  try {
    return new Intl.NumberFormat(undefined, {style: 'currency', currency, maximumFractionDigits: 2}).format(value);
  } catch {
    return `${value.toLocaleString(undefined, {maximumFractionDigits: 2})} ${currency}`;
  }
}

/** Gross revenue stays the headline; cancelled and refunded orders are shown beside it */
function Lost({figures, currency}: {figures: RevenueFigures; currency: string | null}) {
  if (figures.lostOrders === 0) return null;
  return (
    <span className="text-xs font-normal text-neutral-400 tabular-nums">
      {` (cancelled/refunded ${formatMoney(figures.lostRevenue, currency)})`}
    </span>
  );
}

function change(current: number, previous: number): string | null {
  if (previous <= 0) return null;
  const pct = Math.round(((current - previous) / previous) * 100);
  return `${pct >= 0 ? '+' : ''}${pct}% vs previous 30d`;
}

/** Dashboard card: sales credited to marketing emails over the last 30 days */
export function RevenueCard({revenue}: {revenue: AnalyticsRevenue}) {
  const {currency, current, previous, sources, attributionWindowDays} = revenue;
  const email = current.email;
  const share = current.total.revenue > 0 ? Math.round((email.revenue / current.total.revenue) * 1000) / 10 : 0;
  const aov = email.orders > 0 ? email.revenue / email.orders : 0;
  const perEmail = current.marketingEmailsSent > 0 ? email.revenue / current.marketingEmailsSent : 0;
  const trend = change(email.revenue, previous.email.revenue);

  return (
    <Card className="flex h-full flex-col">
      <CardHeader>
        <CardTitle>Sales from email</CardTitle>
        <CardDescription>
          Last 30 days · orders placed within {attributionWindowDays} {attributionWindowDays === 1 ? 'day' : 'days'} of
          a marketing email click
        </CardDescription>
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col gap-5">
        <div>
          <p className="text-3xl font-semibold tracking-tight tabular-nums text-neutral-900">
            {formatMoney(email.revenue, currency)}
            <Lost figures={email} currency={currency} />
          </p>
          <p className="mt-1 text-sm text-neutral-500">
            {`${share}% of ${formatMoney(current.total.revenue, currency)} total sales`}
            {trend && <span className="text-neutral-400">{` · ${trend}`}</span>}
          </p>
        </div>

        <dl className="grid grid-cols-3 gap-4 border-t border-neutral-100 pt-4">
          <div>
            <dt className="text-xs font-medium text-neutral-500">Orders</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums text-neutral-900">
              {email.orders.toLocaleString()}
              <span className="text-xs font-normal text-neutral-400">{` / ${current.total.orders.toLocaleString()}`}</span>
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-neutral-500">Avg. order</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums text-neutral-900">{formatMoney(aov, currency)}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-neutral-500">Per email sent</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums text-neutral-900">{formatMoney(perEmail, currency)}</dd>
          </div>
        </dl>

        <div className="min-h-0 flex-1 overflow-y-auto border-t border-neutral-100 pt-4">
          <p className="mb-2 text-xs font-medium text-neutral-500">By campaign and workflow</p>
          {sources.length === 0 ? (
            <p className="text-sm text-neutral-500">No orders credited to an email in this period yet.</p>
          ) : (
            <ul className="space-y-1">
              {sources.map(source => (
                <li key={`${source.kind}:${source.id}`}>
                  <Link
                    href={`/${source.kind === 'campaign' ? 'campaigns' : 'workflows'}/${source.id}`}
                    className="flex items-center gap-3 rounded-md px-2 py-1.5 transition-colors hover:bg-neutral-50"
                  >
                    <Badge variant="outline" className="flex-shrink-0 text-[10px]">
                      {source.kind === 'campaign' ? 'Campaign' : 'Workflow'}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-sm text-neutral-900">{source.name}</span>
                    <span className="flex-shrink-0 text-xs tabular-nums text-neutral-500">
                      {source.orders} {source.orders === 1 ? 'order' : 'orders'}
                    </span>
                    <span className="w-24 flex-shrink-0 text-right text-sm font-medium tabular-nums text-neutral-900">
                      {formatMoney(source.revenue, currency)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * One line of all-time sales for a campaign or workflow page. Renders nothing until the
 * project has reported an order, so projects that are not shops never see it.
 */
export function SourceRevenueLine({path, sent}: {path: string | null; sent?: number}) {
  const {data} = useSWR<SourceRevenue>(path, {revalidateOnFocus: false});
  if (!data || (data.currency === null && data.orders === 0)) return null;

  return (
    <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 text-sm text-neutral-500">
      <span>
        Sales{' '}
        <span className="font-semibold tabular-nums text-neutral-900">{formatMoney(data.revenue, data.currency)}</span>
        <Lost figures={data} currency={data.currency} />
      </span>
      <span>
        Orders <span className="font-semibold tabular-nums text-neutral-900">{data.orders.toLocaleString()}</span>
      </span>
      {sent !== undefined && sent > 0 && (
        <span>
          Per email sent{' '}
          <span className="font-semibold tabular-nums text-neutral-900">
            {formatMoney(data.revenue / sent, data.currency)}
          </span>
        </span>
      )}
      <span className="text-xs text-neutral-400">
        {`orders within ${data.attributionWindowDays} d of a click`}
      </span>
    </div>
  );
}
