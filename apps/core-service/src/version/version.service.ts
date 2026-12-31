import { Injectable } from '@nestjs/common';
import { PlatformService } from '../platform/platform.service';
import { deployedVersion } from '../platform/deployed-version';
import { deployBuild } from '../platform/deploy-build';
import { publicRetention, type PublicRetention } from '../platform/retention';
import type {
  CallsMode,
  LivesMode,
  MailMode,
  CallRelay,
} from '../platform/entities/platform-config.entity';

export type AppVersionResponse = {
  version: string;
  /**
   * Which BUILD is deployed, when the environment was given one - the commit, short. `null` in
   * production, whose version already names its content because it is built from a tag.
   *
   * DELIBERATELY NOT PART OF `version`: clients parse that field and turn it into a release tag and
   * a download URL, so a `+dev.<sha7>` suffix inside it would offer an update from a GitHub release
   * that does not exist. See `platform/deploy-build.ts`.
   */
  build: string | null;
  minClientVersion: string;
  maintenance: {
    enabled: boolean;
    message: string | null;
  };
  /**
   * The server's kill switch for calls (`platform_config.calls_mode`). Clients hide every call
   * entry point the server would refuse; the refusal itself is chat-delivery-service's, on every
   * call request, so a client that ignores this field is refused rather than obeyed.
   */
  calls: {
    mode: CallsMode;
    /**
     * Which relay carries a group call (`platform_config.call_relay`, WP-GC4): `none` - the mesh,
     * refused past its cap; `call-service` - our SFU, from the start. ENFORCED BY
     * CHAT-DELIVERY-SERVICE, which signs the mode into the room tokens; a client reads it to say
     * what a group call will be, and reads an absent or unknown value as `none`.
     */
    relay: CallRelay;
  };
  /**
   * The server's kill switch for lives (`platform_config.lives_mode`). Clients hide the live card,
   * the viewer and the composer's Live chip while it is `off`; the refusal itself is
   * social-service's and media-service's, on every live request.
   */
  lives: {
    mode: LivesMode;
  };
  /**
   * The server's switch for the Mail tab (`platform_config.mail_mode`): `on` shows it to eligible
   * accounts (etu.emse.fr, emse.fr). A DISPLAY switch only - the web relay is gated separately by
   * chat-gateway's `MAIL_RELAY_ENABLED`. A client reads an absent or unknown value as `off`.
   */
  mail: {
    mode: MailMode;
  };
  /**
   * The retention durations in force, in days (`platform_config.retention_*`, migration 025). The
   * privacy policy renders them, so the text a member reads is the value the services apply; each
   * service reads the column itself at the creation of an item. Absent from an older server.
   */
  retention: PublicRetention;
  /**
   * A CAPABILITY OF THIS ESTATE'S CHAT-GATEWAY, published here because this is the one capability
   * document every client reads: `POST /api/presence` takes the asked ids in its BODY. A client
   * sends the POST only to an estate that says so, because a gateway older than the route answers
   * it `405` - and a stable ships both stores before production deploys, so for days a new phone
   * build talks to the old gateway. The gateway and this service are built from ONE release tag and
   * deployed together, which is what makes this service's word about the gateway true. Always
   * `true` from this release on; its absence is what an older estate looks like
   * (docs/wiki/legacy-compatibility.md, "the presence ids in a URL").
   */
  presencePost: true;
  /**
   * A CAPABILITY OF THIS ESTATE'S SOCIAL- AND MEDIA-SERVICE, published here for the same reason:
   * social-service keeps a post's client id and serves `POST /api/posts/:id/withdraw` (migration
   * 135), media-service opens `single-block` sessions. The client's background publish queue sends
   * nothing to an estate that does not say so - an older one would duplicate a post whose answer was
   * lost - and the three services are built from ONE release tag and deployed together. Always
   * `true` from this release on (docs/wiki/frontend/modules/posts.md#the-background-publish-queue).
   */
  publishQueue: true;
  /**
   * A CAPABILITY OF THIS ESTATE'S SOCIAL-SERVICE, published here for the same reason: it keeps a
   * comment's client id (migration 199's claims) and serves the queue's routes for a QUEUED
   * COMMENT or EDIT - `POST /api/posts/:id/comments/:commentId/withdraw` and
   * `POST /api/posts/:id/edits/:editId/withdraw`. The client's publish queue sends a queued comment
   * or edit only to an estate that says so: an older one drops the comment id (a lost answer then
   * duplicates the comment) and answers both routes `404`. Built from ONE release tag with the other services.
   * Always `true` from this release on (docs/wiki/services/social-service-posts.md, "A queued comment or
   * edit is the same write twice").
   */
  queuedWrites: true;
};

/** Resolves deployed app version and platform gates from core-service. */
@Injectable()
export class VersionService {
  constructor(private readonly platformService: PlatformService) {}

  /** Returns server version metadata and platform gates (no authentication required). */
  async getVersion(): Promise<AppVersionResponse> {
    const platform = await this.platformService.getConfig();
    return {
      // REPORTING, NOT DECIDING - so an unreadable version keeps its harmless default here.
      version: deployedVersion() ?? '0.0.0',
      build: deployBuild(),
      minClientVersion: platform.minClientVersion,
      maintenance: {
        enabled: platform.maintenanceEnabled,
        message: platform.maintenanceMessage,
      },
      calls: {
        mode: platform.callsMode,
        relay: platform.callRelay,
      },
      lives: { mode: platform.livesMode },
      mail: { mode: platform.mailMode },
      retention: publicRetention(platform),
      presencePost: true,
      publishQueue: true,
      queuedWrites: true,
    };
  }
}
