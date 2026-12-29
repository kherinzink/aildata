import { Platform } from 'react-native';

export interface BibleQuote {
  reference: string;
  text: string;
}

export const BIBLE_QUOTES: readonly BibleQuote[] = [
  {
    reference: 'Leviticus 19:33–34',
    text: 'When a foreigner resides among you in your land, do not mistreat them. The foreigner residing among you must be treated as your native-born. Love them as yourself, for you were foreigners in Egypt. I am the Lord your God.',
  },
  {
    reference: 'Exodus 22:21',
    text: 'Do not mistreat or oppress a foreigner, for you were foreigners in Egypt.',
  },
  {
    reference: 'Deuteronomy 10:18–19',
    text: 'He defends the cause of the fatherless and the widow, and loves the foreigner residing among you, giving them food and clothing. And you are to love those who are foreigners, for you yourselves were foreigners in Egypt.',
  },
  {
    reference: 'Deuteronomy 27:19',
    text: 'Cursed is anyone who withholds justice from the foreigner, the fatherless or the widow.',
  },
  {
    reference: 'Psalm 146:9',
    text: 'The Lord watches over the foreigner and sustains the fatherless and the widow, but he frustrates the ways of the wicked.',
  },
  {
    reference: 'Matthew 25:35',
    text: 'For I was hungry and you gave me something to eat, I was thirsty and you gave me something to drink, I was a stranger and you invited me in,',
  },
  {
    reference: 'Matthew 25:40',
    text: "The King will reply, 'Truly I tell you, whatever you did for one of the least of these brothers and sisters of mine, you did for me.'",
  },
  {
    reference: 'Romans 12:13',
    text: 'Share with the Lord’s people who are in need. Practice hospitality.',
  },
  {
    reference: 'Hebrews 13:2',
    text: 'Do not forget to show hospitality to strangers, for by so doing some people have shown hospitality to angels without knowing it.',
  },
  {
    reference: 'Exodus 23:9',
    text: 'Do not oppress a foreigner; you yourselves know how it feels to be foreigners, because you were foreigners in Egypt.',
  },
  {
    reference: 'Zechariah 7:10',
    text: 'Do not oppress the widow or the fatherless, the foreigner or the poor.',
  },
  {
    reference: '3 John 1:5',
    text: 'Dear friend, you are faithful in what you are doing for the brothers and sisters, even though they are strangers to you.',
  },
];

const QUOTE_INDEX_STORAGE_KEY = 'aildata_subtitle_quote_index';

// Cache per page load so React re-mounts or StrictMode checks do not skip quotes.
let cachedPageLoadQuote: BibleQuote | null = null;

/**
 * Advances through BIBLE_QUOTES in sequential rolling order once per page load.
 * Uses browser localStorage on web (non-sensitive UI index only) and falls back
 * cleanly when storage is unavailable.
 */
export function getRollingBibleQuoteForPageLoad(): BibleQuote {
  if (cachedPageLoadQuote) {
    return cachedPageLoadQuote;
  }

  if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(QUOTE_INDEX_STORAGE_KEY);
      const parsed = raw !== null ? Number.parseInt(raw, 10) : Number.NaN;
      const nextIndex =
        Number.isInteger(parsed) && parsed >= 0 && parsed < BIBLE_QUOTES.length
          ? (parsed + 1) % BIBLE_QUOTES.length
          : 0;
      localStorage.setItem(QUOTE_INDEX_STORAGE_KEY, String(nextIndex));
      cachedPageLoadQuote = BIBLE_QUOTES[nextIndex];
      return cachedPageLoadQuote;
    } catch {
      // Ignore privacy-mode or storage-quota errors and fall through
    }
  }

  const fallbackIndex = Math.floor(Math.random() * BIBLE_QUOTES.length);
  cachedPageLoadQuote = BIBLE_QUOTES[fallbackIndex];
  return cachedPageLoadQuote;
}
