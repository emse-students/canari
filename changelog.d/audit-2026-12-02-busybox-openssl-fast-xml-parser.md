### Fixed - the dependency audit is green again: fast-xml-parser, busybox and openssl

fast-xml-parser 5.12.1 in chat-delivery-service and media-service (lockfiles only); busybox r32 and openssl 3.5.10 upgraded in the images we build (nginx, adminer, frontend-ssr, which also drops its unused npm and the node-tar findings it carried); the upstream images with no fix yet are allowlisted by package version ([cicd](docs/wiki/cicd.md#the-audit-blocks-on-what-we-ship-2026-11-17)).
