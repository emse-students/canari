### Security - social-service pins unzipper past its Zip Slip advisory

`exceljs` 4.4 pulls `unzipper` 0.10.14, named by GHSA-2756-j7rr-9464 (Zip Slip, <= 0.12.3), and the dependency audit blocked every pull request. An override pins `unzipper` ^0.12.5; the service only writes workbooks, and the specs that read them back pass ([the audit gate](docs/wiki/cicd.md#the-audit-blocks-on-what-we-ship-2026-11-17)).
