## Reading owed - a page opened by a link starts at its top, and a comment notification centres its comment

target: 1.8.4

Built in #4225. On the first `1.8.4` alpha, on both phones: (1) tap a comment notification (a
`?comment=` link): the post opens with THAT comment centred, not at the previous page's offset; (2)
swipe between the main tabs a few times: no tab opens at another tab's offset and nothing jumps after it
is drawn. Passes on both phones.
