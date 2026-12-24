import { Global, Module } from '@nestjs/common';
import { GridService } from './grid.service';

/**
 * The campus and formation grid as a service every module may ask, whatever it validates (a rule, a
 * read grant, a form's criteria, a public `?space=`). Global so the many call sites need no wiring.
 * Its controller is registered by `AssociationsModule`, before `SpacesController`.
 */
@Global()
@Module({
  providers: [GridService],
  exports: [GridService],
})
export class GridModule {}
