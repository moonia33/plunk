/**
 * Records conversions from stored order events: `node dist/scripts/backfill-conversions.js [projectId]`.
 * Safe to run again.
 */
import {prisma} from '../database/prisma.js';
import {redis} from '../database/redis.js';
import {ConversionService} from '../services/ConversionService.js';

const projectId = process.argv[2];
const result = await ConversionService.backfill(projectId);
console.log(`Processed ${result.orders} orders and ${result.statusChanges} status changes`);
await prisma.$disconnect();
redis.disconnect();
