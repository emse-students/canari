# The glass header of the phone conversations is back

Owner, 2026-12-09. (principle 7, simplicity: the phone
   header has one shape again, the same one iOS and Android drew until 1.9.1). *"Je ne veux pas
   revenir sur le style verre, je veux revenir au style verre que tu viens de retirer sur les
   conversations mobiles."* Pull request 4620 had replaced the three floating glass pieces by an
   opaque in-flow bar; that half is reverted (the glass layer, the native twins, the
   `--chat-header-height` reserve, `chatChromeBarsGlass.test.ts`). The tab bar reserve of the same
   pull request stays. The website keeps its classic header.
