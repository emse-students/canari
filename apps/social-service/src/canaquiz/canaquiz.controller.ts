import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { questionRefusal } from './canaquiz-question';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { RouteParams } from '../common/route-params';
import { CanaquizEnabledGuard } from './canaquiz-enabled.guard';
import { CanaquizService } from './canaquiz.service';
import { SaveQuizDto } from './dto/quiz.dto';

/**
 * CanaQuiz authoring (slice 1). 404 everywhere while `CANAQUIZ_ENABLED` is off: the enabled guard is
 * declared BEFORE the auth guard so a closed estate answers every caller the same.
 */
@RouteParams({ id: 'uuid' })
@Controller('canaquiz')
@UseGuards(CanaquizEnabledGuard, NginxAuthGuard)
export class CanaquizController {
  constructor(private readonly service: CanaquizService) {}

  /** Whether the feature is open on this estate: the client draws its entry point on a 200. */
  @Get('status')
  status() {
    return { enabled: true };
  }

  /** The caller's quizzes: personal ones and those of the associations whose forms they manage. */
  @Get('quizzes')
  list(@Headers('x-user-id') userId: string) {
    return this.service.listMine(userId);
  }

  /** Creates a quiz, personal or for an association the caller manages. */
  @Post('quizzes')
  create(@Headers('x-user-id') userId: string, @Body() dto: SaveQuizDto) {
    return this.service.create(userId, dto);
  }

  /**
   * Uploads the image of a question of a quiz NOT YET CREATED (the create page): recorded unbound,
   * citable only by the caller's next save. Declared before `quizzes/:id/image`.
   */
  @Post('quizzes/image')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 8 * 1024 * 1024 } }))
  uploadUnboundImage(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('authorization') authorization?: string
  ) {
    if (!file) throw questionRefusal('config_invalid');
    return this.service.uploadImage(null, file, userId, false, authorization);
  }

  /** Uploads the image of a question of quiz `id`: only someone who may rewrite it. */
  @Post('quizzes/:id/image')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 8 * 1024 * 1024 } }))
  uploadImage(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined,
    @Param('id') id: string,
    @Headers('authorization') authorization?: string
  ) {
    if (!file) throw questionRefusal('config_invalid');
    return this.service.uploadImage(id, file, userId, globalAdmin === 'true', authorization);
  }

  /** One quiz with its questions, for the one who manages it. */
  @Get('quizzes/:id')
  get(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined,
    @Param('id') id: string
  ) {
    return this.service.get(id, userId, globalAdmin === 'true');
  }

  /** Replaces a quiz's metadata and questions (the revision it was opened on must be current). */
  @Put('quizzes/:id')
  update(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined,
    @Param('id') id: string,
    @Body() dto: SaveQuizDto
  ) {
    return this.service.update(id, userId, dto, globalAdmin === 'true');
  }

  /** Retires a quiz. */
  @Delete('quizzes/:id')
  @HttpCode(204)
  async remove(
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined,
    @Param('id') id: string
  ) {
    await this.service.remove(id, userId, globalAdmin === 'true');
  }
}
