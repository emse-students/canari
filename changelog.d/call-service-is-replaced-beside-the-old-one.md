### Fixed - a release no longer fails the calls being set up: call-service is replaced beside the old replica

call-service joins the overlap services: the new replica starts, the frontend's list moves to it, and the old one closes its listener and exits when its last room is over. A release still ends the calls it carries (the rooms are in process memory); what is gone is the failure of a call set up during the release. See [call-service](docs/wiki/services/call-service.md#a-release-replaces-this-service-beside-the-old-one-2026-12-02).
