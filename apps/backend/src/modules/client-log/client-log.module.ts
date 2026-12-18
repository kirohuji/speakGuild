import { Module } from '@nestjs/common';
import { ClientLogAdminController } from './client-log-admin.controller';
import { ClientLogController } from './client-log.controller';
import { ClientLogService } from './client-log.service';

@Module({
  controllers: [ClientLogController, ClientLogAdminController],
  providers: [ClientLogService],
  exports: [ClientLogService],
})
export class ClientLogModule {}
