import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TimetableLink } from './entities/timetable-link.entity';
import { TimetableSettings } from './entities/timetable-settings.entity';
import { TimetableController } from './timetable.controller';
import { TimetableService } from './timetable.service';

/** The personal timetable (migration 232, docs/wiki/timetable.md): a switch, encrypted ICS links, on-demand reads. */
@Module({
  imports: [TypeOrmModule.forFeature([TimetableSettings, TimetableLink])],
  controllers: [TimetableController],
  providers: [TimetableService],
})
export class TimetableModule {}
