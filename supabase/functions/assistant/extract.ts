/**
 * Reads dates, times and places straight from Kelly's own words, as a safety net for when the AI
 * (especially the lighter fallback model) leaves them out or garbles them. Only ever fills in details
 * the AI didn't give; it never overrides one it did.
 */

export interface Details {
  date?: string
  time?: string
  endTime?: string
  location?: string
}

interface Day {
  y: number
  m: number
  d: number
}

const pad = (n: number) => String(n).padStart(2, '0')
const iso = ({ y, m, d }: Day) => `${y}-${pad(m)}-${pad(d)}`

function addDays(day: Day, n: number): Day {
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d + n))
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }
}

/** Monday = 1 … Sunday = 7 */
function weekday(day: Day): number {
  const w = new Date(Date.UTC(day.y, day.m - 1, day.d)).getUTCDay()
  return w === 0 ? 7 : w
}

/** Today's date from the app's "now" ("2026年12月6日星期日 21:48"), else from the server clock in Malaysia. */
export function todayFrom(now: string): Day {
  const m = now.match(/(\d{4})\s*[年/-]\s*(\d{1,2})\s*[月/-]\s*(\d{1,2})/)
  if (m) return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) }
  const local = new Date(Date.now() + 8 * 3600_000)
  return { y: local.getUTCFullYear(), m: local.getUTCMonth() + 1, d: local.getUTCDate() }
}

const DAY_NUM: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7 }

function findDate(text: string, today: Day): string | undefined {
  let m = text.match(/(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})/)
  if (m) return iso({ y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) })

  m = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/)
  if (m) {
    const month = Number(m[1])
    const dayOfMonth = Number(m[2])
    if (month >= 1 && month <= 12 && dayOfMonth >= 1 && dayOfMonth <= 31) {
      // A month already well past this year means next year ("1月5日" said in December).
      const y = month < today.m - 1 ? today.y + 1 : today.y
      return iso({ y, m: month, d: dayOfMonth })
    }
  }

  if (/大后天/.test(text)) return iso(addDays(today, 3))
  if (/后天/.test(text)) return iso(addDays(today, 2))
  if (/明天|明日/.test(text)) return iso(addDays(today, 1))
  if (/今天|今日/.test(text)) return iso(today)

  // 下星期三 / 下周日 / 下下礼拜一 / 这周五 / 星期六
  m = text.match(/(下下|下|这|本)?\s*(?:个)?\s*(?:星期|礼拜|周)\s*([一二三四五六日天1-7])/)
  if (m) {
    const target = DAY_NUM[m[2]]
    const thisMonday = addDays(today, 1 - weekday(today))
    const weeks = m[1] === '下下' ? 2 : m[1] === '下' ? 1 : 0
    if (weeks > 0 || m[1]) return iso(addDays(thisMonday, weeks * 7 + target - 1))
    // A bare "星期六": the next one from today (today counts).
    const ahead = (target - weekday(today) + 7) % 7
    return iso(addDays(today, ahead))
  }
  return undefined
}

const PERIOD = '(早上|上午|早|中午|下午|晚上|晚)?'
const CLOCK = '(\\d{1,2})\\s*(?:[:：]\\s*(\\d{2})|点\\s*(半|(\\d{1,2})\\s*分?)?)'

function toTime(period: string | undefined, h: number, min: number): string | undefined {
  let hour = h
  if ((period === '下午' || period === '晚上' || period === '晚') && hour < 12) hour += 12
  if (period === '中午' && hour < 11) hour += 12
  if (hour > 23 || min > 59) return undefined
  return `${pad(hour)}:${pad(min)}`
}

function minutes(m: RegExpMatchArray, offset: number): number {
  if (m[offset + 1]) return Number(m[offset + 1])
  if (m[offset + 2] === '半') return 30
  if (m[offset + 3]) return Number(m[offset + 3])
  return 0
}

function findTimes(text: string): Pick<Details, 'time' | 'endTime'> {
  const range = new RegExp(`${PERIOD}\\s*${CLOCK}\\s*(?:开始)?\\s*(?:到|至|-|~|～|—)\\s*${PERIOD}\\s*${CLOCK}`)
  let m = text.match(range)
  if (m) {
    const start = toTime(m[1], Number(m[2]), minutes(m, 2))
    // "下午2点到4点": the end inherits the start's part of day.
    const end = toTime(m[6] ?? m[1], Number(m[7]), minutes(m, 7))
    if (start) return { time: start, endTime: end }
  }
  m = text.match(new RegExp(`${PERIOD}\\s*${CLOCK}`))
  if (m) {
    const time = toTime(m[1], Number(m[2]), minutes(m, 2))
    if (time) return { time }
  }
  return {}
}

const NOT_A_PLACE = /^(早上|上午|中午|下午|晚上|今天|明天|后天|下|这|本|星期|礼拜|周|哪|\d)/

function findLocation(text: string): string | undefined {
  const patterns = [
    /(?:地点|地址|场地)\s*(?:在|是|[:：])?\s*([^，,。；;！!？?\n]+?)\s*(?=[，,。；;！!？?\n]|$|早上|上午|中午|下午|晚上|\d{1,2}\s*[点:：])/,
    /(?:^|[，,。\s点半])在\s*([A-Za-z一-龥][^，,。；;！!？?\n]{0,40}?)\s*(?=上课|开课|放|做|进行|[，,。；;！!？?\n]|$)/,
  ]
  for (const p of patterns) {
    const m = text.match(p)
    const place = m?.[1]?.replace(/的$/, '').trim()
    if (place && place.length <= 60 && !NOT_A_PLACE.test(place)) return place
  }
  return undefined
}

/** Everything that can be read reliably from one message. */
export function extractDetails(message: string, now: string): Details {
  const text = message.replace(/\s+/g, ' ')
  const out: Details = { ...findTimes(text) }
  const date = findDate(text, todayFrom(now))
  if (date) out.date = date
  const location = findLocation(text)
  if (location) out.location = location
  return out
}
