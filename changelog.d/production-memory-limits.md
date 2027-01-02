### Security - every production container has a memory limit

One leaking service could take the whole shared host; each now has a ceiling far above its measured use, CI refuses a service without one, and media-service streams its internal read instead of buffering the whole object ([docker](docs/wiki/infrastructure/docker.md#memory-limits-in-production)).
