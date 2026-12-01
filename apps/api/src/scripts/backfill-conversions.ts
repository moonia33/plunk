/**
 * Records conversions from stored order events:
 * `node dist/scripts/backfill-conversions.js [projectId] [--reattribute]`.
 * Safe to run again; `--reattribute` re-credits recorded orders under the current rules.
 */
import {prisma} from '../database/prisma.js';
import {redis} from '../database/redis.js';
import {ConversionService} from '../services/ConversionService.js';

const args = process.argv.slice(2);
const reattribute = args.includes('--reattribute');
const projectId = args.find(arg => !arg.startsWith('--'));
const result = await ConversionService.backfill(projectId, reattribute);
console.log(`Processed ${result.orders} orders and ${result.statusChanges} status changes`);
await prisma.$disconnect();
redis.disconnect();
