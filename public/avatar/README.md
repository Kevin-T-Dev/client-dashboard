# Assistant avatar images

Drop the avatar frames here. Until `closed.png` exists, the app shows a placeholder circle.

| File | Mouth | Eyes | Needed |
|---|---|---|---|
| `closed.png` | closed | open | yes (idle + bubble) |
| `half.png` | half open | open | for talking |
| `open.png` | open ("ah") | open | for talking |
| `blink.png` | closed | closed | optional, idle blink |

- Square 1:1, 1024 × 1024 px, PNG (transparent background preferred)
- Head and shoulders, face centred: the bubble crops to a circle
- Every frame identical except the mouth (and eyes for blink), or the avatar jitters
- Under ~300 KB each

Talking animation needs all three of `closed`, `half` and `open`; with only `closed` the avatar pulses instead.
