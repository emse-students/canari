### Fixed - a member admitted while a group call rings now rings, from the server's own call state

The delivery service tells a member admitted to a group while a group call rings that the call is there (ids only, no MLS content), so the ring no longer depends on an invite sealed before they joined; the call's media key across an add is a separate entry ([calls](docs/wiki/frontend/modules/calls.md#a-member-admitted-while-a-group-call-rings-is-rung-by-the-server-2026-12-10)).
