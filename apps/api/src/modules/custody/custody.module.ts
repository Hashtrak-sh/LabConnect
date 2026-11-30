import { Module } from '@nestjs/common';
import { BookingModule } from '../booking/booking.module.js';
import { FilesModule } from '../files/files.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { PlatformModule } from '../platform/platform.module.js';
import { CustodyController } from './custody.controller.js';
import { CustodyService } from './custody.service.js';

/**
 * Custody at the lab counter, HTTP side (I5-LAB-01): scans, receipt photos, receipts and the
 * Checker's decisions. The transitions go through the process's booking engine (BookingModule),
 * whose registry carries the custody rules (`registerReceiptRules`).
 */
@Module({
  imports: [PlatformModule, IdentityModule, FilesModule, BookingModule],
  controllers: [CustodyController],
  providers: [CustodyService],
})
export class CustodyModule {}
