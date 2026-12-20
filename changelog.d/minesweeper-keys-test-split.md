### Fixed - the Minesweeper keys test no longer times out on a loaded CI shard

One case mounted the whole modal twice (about 1 s alone, 5 s under load); it is now one case per mode, each with its own budget. Test only.
