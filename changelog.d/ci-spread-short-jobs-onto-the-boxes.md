### Changed - more of the short CI jobs run on the self-hosted boxes, and only while they are not the longer queue

The seven npm audits, the secret scan, the two lockfile guards and the harness self-tests join the jobs
routed to the `canari-pve` runners, and the router now reads the queues of the boxes and of hosted at
decision time instead of routing blind, and `Detect changes` itself runs on the box from the event alone ([cicd](docs/wiki/cicd.md#the-short-linux-jobs-run-on-a-self-hosted-runner-when-the-switch-is-on)).
