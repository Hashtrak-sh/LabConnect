import { Module } from '@nestjs/common';
import { BookingModule } from '../booking/booking.module.js';
import { FilesModule } from '../files/files.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { PlatformModule } from '../platform/platform.module.js';
import { PublicReportsController } from './public-reports.controller.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

/**
 * Reports, HTTP side (I5-LAB-04): uploads, versions, review and release, the report view and
 * downloads. The transitions go through the process's booking engine (BookingModule), whose
 * registry carries the report rules (`registerReportRules`).
 */
@Module({
  imports: [PlatformModule, IdentityModule, FilesModule, BookingModule],
  controllers: [ReportsController, PublicReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
