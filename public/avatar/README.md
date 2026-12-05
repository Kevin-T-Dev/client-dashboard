# Avatar images

Kelly's assistant avatar. All files are 512×512 WebP (resized from the 1254×1254 originals).

| File | Used for |
|---|---|
| `ai-initial-expression.webp` | Idle, and listening (with a green ring); fallback for anything missing |
| `ai-loading.webp` | Thinking, while waiting for the AI |
| `ai-explaining.webp` | Speaking |
| `ai-complete-crud-tasks.webp` | Happy, after a change was made |
| `ai-error.webp` | Sorry, when the AI couldn't make a change |
| `error.webp` | Connection, server or microphone errors |
| `login-icon.webp` | App mark on the sign-in, register and waiting screens |
| `dashboard-icon.webp` | App mark inside the dashboard; also the source of `/favicon.png` |

Mapping lives in `src/features/assistant/Avatar.tsx` (`FILES`) and `src/components/layout/Brand.tsx`.

To replace one: keep the same file name, square, same framing (head and shoulders, centred), same pink background.
