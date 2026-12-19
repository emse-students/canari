import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { VIEW_AS_FEEDS, type ViewAsFeed } from './list-feed';

/**
 * `GET /posts/admin/view-as`: the member (`asUserId`), the feed and the page. The whitelisting pipe
 * strips every other key, so a ranked-list parameter (`asOf`, `cursor`, `ranked`) never reaches the
 * service: the tool can neither write a ranking snapshot nor ask for one.
 */
export class ViewAsListQueryDto {
  /** The member whose audience is read. Never taken from `x-user-id`: that is the admin. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  asUserId!: string;

  @IsIn([...VIEW_AS_FEEDS])
  feed!: ViewAsFeed;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000)
  offset?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  promo?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  formation?: string;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  withReplays?: boolean;
}

/** `GET /posts/admin/view-as/post/:postId`: the member whose audience the post is checked against. */
export class ViewAsExplainQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  asUserId!: string;
}
