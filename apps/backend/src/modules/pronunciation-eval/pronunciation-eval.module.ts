import { Module } from '@nestjs/common';
import { PronunciationEvalController } from './pronunciation-eval.controller';
import { PronunciationEvalService } from './pronunciation-eval.service';
import { TencentSoeClient } from './tencent-soe.client';

@Module({
  controllers: [PronunciationEvalController],
  providers: [PronunciationEvalService, TencentSoeClient],
})
export class PronunciationEvalModule {}
