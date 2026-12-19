import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { memoryStorage } from 'multer';
import type { Request } from 'express';
import { requireAuthSession } from '../auth/session.util';
import { PronunciationEvalService } from './pronunciation-eval.service';

@Controller('pronunciation-eval')
export class PronunciationEvalController {
  constructor(private readonly pronunciationEvalService: PronunciationEvalService) {}

  @Post('score')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60000, limit: 30 } })
  @UseInterceptors(FileInterceptor('audio', {
    storage: memoryStorage(),
    limits: { fileSize: 1024 * 1024 * 20 },
  }))
  async score(
    @Req() req: Request,
    @UploadedFile() file: Express.Multer.File,
    @Body('refText') refText?: string,
  ) {
    await requireAuthSession(req);
    if (!file) throw new BadRequestException('未收到音频文件');
    return this.pronunciationEvalService.score(file.buffer, file.originalname || 'recording.webm', refText);
  }
}
