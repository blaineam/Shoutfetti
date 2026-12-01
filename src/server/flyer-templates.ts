// Original starting designs. No company names, logos or brand artwork.
//
// Each design is a "look" (colors, fonts, art, words). The same look is laid out for every size,
// so a post, a story, a profile picture and a cover can all match.
import {
  CATEGORIES, type Decoration, FORMATS, type FlyerDoc, type FlyerElement, type FlyerTemplate, type FormatKey,
  type Role, type SafeArea, type StyleKit, type TemplateCategory, type TextElement,
} from '../shared/flyer.ts';
import { type Language, msg } from '../shared/i18n/core.ts';
import type { Part } from '../shared/template.ts';
import { trFlyer } from './i18n.ts';

type Words = readonly [text: string, font: string, color: string];

interface Look {
  key: string;
  name: string;
  category: TemplateCategory;
  /** Background color, and a second color to fade to ('' for none). */
  bg: readonly [string, string];
  art: Decoration;
  artColors: readonly string[];
  kicker?: Words;
  title: Words;
  /** Heading style: bold, and ALL CAPS. */
  titleStyle?: { bold?: boolean; caps?: boolean };
  body: Words;
  /** Text, its color, and the color of the button-like panel behind it. */
  cta?: readonly [text: string, color: string, panel: string];
  /** A white card behind the words. */
  card?: string;
  /** A line that greets by name (birthday, thank-you). */
  greeting?: { before: string; after: string; fallback: string; font: string; color: string; size: number };
  /** The color of rings and borders on profile pictures and frames. */
  ring: string;
  ring2: string;
}

const BOLD = new Set([
  'playfair-display', 'lora', 'montserrat', 'nunito', 'fredoka', 'dancing-script', 'caveat', 'oswald', 'raleway', 'poppins',
  'merriweather', 'cinzel', 'quicksand', 'comfortaa', 'amatic-sc', 'baloo-2',
]);

const LOOKS: Look[] = [
  // Seasons and holidays
  {
    key: 'winter-holiday', name: msg('Winter holidays'), category: 'season', bg: ['#0f2d3f', '#164e63'], art: 'snow', artColors: ['#ffffff', '#bae6fd'],
    kicker: ['Warm wishes', 'great-vibes', '#fde68a'], title: ['Holiday Gift Event', 'playfair-display', '#ffffff'], titleStyle: { bold: true },
    body: ['Gift ideas for everyone on your list, wrapped and ready.', 'montserrat', '#e0f2fe'], cta: ['Ask me about gift sets', '#0f2d3f', '#fde68a'],
    ring: '#fde68a', ring2: '#bae6fd',
  },
  {
    key: 'spring-bloom', name: msg('Spring'), category: 'season', bg: ['#fdf2f8', '#fce7f3'], art: 'petals', artColors: ['#f9a8d4', '#f472b6', '#a7f3d0'],
    kicker: ['Hello, spring', 'dancing-script', '#be185d'], title: ['Fresh Picks for a New Season', 'playfair-display', '#831843'], titleStyle: { bold: true },
    body: ['Light, bright favorites to refresh your routine.', 'lora', '#500724'], cta: ['Book a time with me', '#ffffff', '#be185d'],
    ring: '#be185d', ring2: '#a7f3d0',
  },
  {
    key: 'summer-glow', name: msg('Summer'), category: 'season', bg: ['#fff7ed', '#fed7aa'], art: 'sparkles', artColors: ['#f59e0b', '#fb7185', '#38bdf8'],
    title: ['Summer Glow', 'pacifico', '#c2410c'], body: ['Everything you need for sunny days and long evenings.', 'nunito', '#431407'],
    cta: ['Message me to see what is new', '#ffffff', '#ea580c'], ring: '#ea580c', ring2: '#38bdf8',
  },
  {
    key: 'autumn-warmth', name: msg('Autumn'), category: 'season', bg: ['#fffbeb', '#fde68a'], art: 'leaves', artColors: ['#b45309', '#dc2626', '#d97706', '#65a30d'],
    kicker: ['Cozy season', 'caveat', '#9a3412'], title: ['Fall Favorites', 'playfair-display', '#7c2d12'], titleStyle: { bold: true },
    body: ['Rich colors and comforting treats for cooler days.', 'lora', '#451a03'], cta: ['Reply to reserve yours', '#ffffff', '#9a3412'],
    ring: '#9a3412', ring2: '#d97706',
  },
  {
    key: 'valentine', name: msg('Sweethearts'), category: 'season', bg: ['#fff1f2', '#fecdd3'], art: 'hearts', artColors: ['#e11d48', '#fb7185', '#f43f5e'],
    title: ['Treat Someone Sweet', 'dancing-script', '#9f1239'], titleStyle: { bold: true },
    body: ['A little something for your favorite people, yourself included.', 'nunito', '#4c0519'], cta: ['Ask me for gift ideas', '#ffffff', '#e11d48'],
    ring: '#e11d48', ring2: '#fb7185',
  },
  {
    key: 'new-year', name: msg('New year'), category: 'season', bg: ['#0b1026', '#1e1b4b'], art: 'sparkles', artColors: ['#fde68a', '#ffffff', '#a5b4fc'],
    kicker: ['Cheers to a new year', 'sacramento', '#fde68a'], title: ['Happy New Year', 'abril-fatface', '#ffffff'],
    body: ['Wishing you a bright year ahead.', 'raleway', '#e0e7ff'], cta: ['Let us make it a great one', '#1e1b4b', '#fde68a'], ring: '#fde68a', ring2: '#a5b4fc',
  },
  {
    key: 'easter-pastels', name: msg('Easter and spring pastels'), category: 'season', bg: ['#f0fdf4', '#fef9c3'], art: 'flowers', artColors: ['#f9a8d4', '#a5b4fc', '#fde047', '#86efac'],
    kicker: ['Hoppy spring', 'amatic-sc', '#15803d'], title: ['Spring Basket Treats', 'baloo-2', '#9d174d'], titleStyle: { bold: true },
    body: ['Sweet little things to brighten your week.', 'quicksand', '#14532d'], cta: ['Ask me what is new', '#ffffff', '#15803d'], ring: '#f472b6', ring2: '#86efac',
  },
  {
    key: 'mothers-day', name: msg('Mother’s Day'), category: 'season', bg: ['#fff1f2', '#ffe4e6'], art: 'flowers', artColors: ['#fb7185', '#f9a8d4', '#fda4af', '#fcd34d'],
    kicker: ['For the one who does it all', 'satisfy', '#9f1239'], title: ['Happy Mother’s Day', 'playfair-display', '#881337'], titleStyle: { bold: true },
    body: ['Gift ideas she will love, picked just for her.', 'lora', '#4c0519'], cta: ['Message me to order', '#ffffff', '#be123c'], ring: '#be123c', ring2: '#fda4af',
  },
  {
    key: 'fathers-day', name: msg('Father’s Day'), category: 'season', bg: ['#f1f5f9', '#dbeafe'], art: 'stars', artColors: ['#1d4ed8', '#64748b', '#f59e0b'],
    kicker: ['For the dad in your life', 'oswald', '#1e3a8a'], title: ['Happy Father’s Day', 'oswald', '#0f172a'], titleStyle: { bold: true, caps: true },
    body: ['Thoughtful gifts he will actually use.', 'montserrat', '#1e293b'], cta: ['Ask me for ideas', '#ffffff', '#1d4ed8'], ring: '#1d4ed8', ring2: '#f59e0b',
  },
  {
    key: 'halloween', name: msg('Halloween'), category: 'season', bg: ['#1c1917', '#431407'], art: 'sparkles', artColors: ['#fb923c', '#a855f7', '#fde047'],
    kicker: ['Boo to you', 'permanent-marker', '#fb923c'], title: ['Spooky Savings', 'abril-fatface', '#ffffff'],
    body: ['Treats, not tricks, all week long.', 'nunito', '#fed7aa'], cta: ['Reply to claim yours', '#1c1917', '#fb923c'], ring: '#fb923c', ring2: '#a855f7',
  },
  {
    key: 'thanksgiving', name: msg('Thanksgiving'), category: 'season', bg: ['#fffbeb', '#fed7aa'], art: 'leaves', artColors: ['#b45309', '#9a3412', '#ca8a04'],
    kicker: ['With gratitude', 'dancing-script', '#92400e'], title: ['Thankful for You', 'playfair-display', '#7c2d12'], titleStyle: { bold: true },
    body: ['Wishing you a warm, full table and good company.', 'lora', '#451a03'], ring: '#b45309', ring2: '#65a30d',
  },
  {
    key: 'christmas', name: msg('Christmas'), category: 'season', bg: ['#14532d', '#166534'], art: 'snow', artColors: ['#ffffff', '#fecaca', '#fde68a'],
    kicker: ['Merry and bright', 'great-vibes', '#fde68a'], title: ['Merry Christmas', 'playfair-display', '#ffffff'], titleStyle: { bold: true },
    body: ['Thank you for being part of my year.', 'lora', '#dcfce7'], cta: ['Gift sets are ready', '#14532d', '#fecaca'], ring: '#fecaca', ring2: '#fde68a',
  },
  {
    key: 'back-to-school', name: msg('Back to school'), category: 'season', bg: ['#eff6ff', '#dbeafe'], art: 'dots', artColors: ['#2563eb', '#f59e0b', '#16a34a', '#dc2626'],
    kicker: ['Fresh start', 'shadows-into-light', '#1e40af'], title: ['Back to School', 'fredoka', '#1e3a8a'], titleStyle: { bold: true },
    body: ['Get ready for busy mornings and bright new routines.', 'nunito', '#1e293b'], cta: ['Message me to get started', '#ffffff', '#2563eb'], ring: '#2563eb', ring2: '#f59e0b',
  },
  {
    key: 'beach-day', name: msg('Beach day'), category: 'season', bg: ['#ecfeff', '#a5f3fc'], art: 'bubbles', artColors: ['#0891b2', '#06b6d4', '#f59e0b'],
    kicker: ['Sun and sand', 'pacifico', '#0e7490'], title: ['Beach Day Picks', 'baloo-2', '#164e63'], titleStyle: { bold: true },
    body: ['Easy favorites for long, sunny days.', 'quicksand', '#083344'], cta: ['Ask me for my list', '#ffffff', '#0e7490'], ring: '#0891b2', ring2: '#f59e0b',
  },
  {
    key: 'cozy-winter', name: msg('Cozy winter'), category: 'season', bg: ['#f8fafc', '#e2e8f0'], art: 'snow', artColors: ['#60a5fa', '#94a3b8', '#a78bfa'],
    kicker: ['Warm up', 'caveat', '#475569'], title: ['Cozy Season', 'playfair-display', '#1e293b'], titleStyle: { bold: true },
    body: ['Soft, comforting favorites for cold days.', 'lora', '#334155'], cta: ['Message me to order', '#ffffff', '#475569'], ring: '#475569', ring2: '#60a5fa',
  },

  // Celebrations
  {
    key: 'birthday', name: msg('Birthday wishes'), category: 'celebrate', bg: ['#f5f3ff', '#ddd6fe'], art: 'balloons', artColors: ['#8b5cf6', '#ec4899', '#f59e0b', '#14b8a6'],
    card: '#ffffff', title: ['Happy Birthday!', 'pacifico', '#6d28d9'], body: ['Wishing you a year full of good things.', 'montserrat', '#1d1530'],
    greeting: { before: '', after: '', fallback: 'to you', font: 'fredoka', color: '#db2777', size: 96 }, ring: '#8b5cf6', ring2: '#ec4899',
  },
  {
    key: 'party', name: msg('Party invitation'), category: 'celebrate', bg: ['#fdf4ff', '#fae8ff'], art: 'confetti', artColors: ['#d946ef', '#06b6d4', '#facc15', '#22c55e'],
    kicker: ['You are invited', 'great-vibes', '#a21caf'], title: ['Pamper Party', 'fredoka', '#701a75'], titleStyle: { bold: true },
    body: ['Good company, fun things to try, and time just for you.', 'nunito', '#3b0764'], cta: ['Reply for the date and place', '#ffffff', '#a21caf'],
    ring: '#d946ef', ring2: '#06b6d4',
  },
  {
    key: 'thank-you', name: msg('Thank you'), category: 'celebrate', bg: ['#f0fdfa', '#ccfbf1'], art: 'sparkles', artColors: ['#0d9488', '#f59e0b'],
    title: ['Thank You', 'great-vibes', '#115e59'], body: ['Your support means so much. I am glad to have you as a customer.', 'lora', '#042f2e'],
    greeting: { before: '', after: ',', fallback: '', font: 'lora', color: '#134e4a', size: 68 }, ring: '#0d9488', ring2: '#f59e0b',
  },
  {
    key: 'baby-shower', name: msg('Baby shower'), category: 'celebrate', bg: ['#f0f9ff', '#fdf2f8'], art: 'stars', artColors: ['#7dd3fc', '#f9a8d4', '#fde68a'],
    kicker: ['Welcome, little one', 'sacramento', '#0369a1'], title: ['Baby Shower', 'fredoka', '#be185d'], titleStyle: { bold: true },
    body: ['Join us to celebrate the sweetest new arrival.', 'nunito', '#1e293b'], cta: ['Reply to RSVP', '#ffffff', '#0284c7'], ring: '#7dd3fc', ring2: '#f9a8d4',
  },
  {
    key: 'wedding', name: msg('Wedding'), category: 'celebrate', bg: ['#fffdf7', '#fef3c7'], art: 'flowers', artColors: ['#e5c07b', '#f5d0c5', '#d4b483'],
    kicker: ['Together with love', 'sacramento', '#8a6d3b'], title: ['You Are Invited', 'cinzel', '#5b4424'], titleStyle: { bold: true },
    body: ['Please join us for a day of joy and celebration.', 'lora', '#3f2f1a'], cta: ['Kindly reply', '#ffffff', '#7a5c2e'], ring: '#b8893f', ring2: '#f5d0c5',
  },
  {
    key: 'graduation', name: msg('Graduation'), category: 'celebrate', bg: ['#1e1b4b', '#312e81'], art: 'stars', artColors: ['#fbbf24', '#ffffff', '#a5b4fc'],
    kicker: ['Congratulations', 'great-vibes', '#fbbf24'], title: ['You Did It!', 'fredoka', '#ffffff'], titleStyle: { bold: true },
    body: ['So proud of everything you have achieved.', 'raleway', '#e0e7ff'], ring: '#fbbf24', ring2: '#a5b4fc',
  },
  {
    key: 'anniversary', name: msg('Anniversary'), category: 'celebrate', bg: ['#fdf2f8', '#fce7f3'], art: 'hearts', artColors: ['#be185d', '#f472b6', '#fbbf24'],
    kicker: ['Celebrating love', 'dancing-script', '#9d174d'], title: ['Happy Anniversary', 'playfair-display', '#831843'], titleStyle: { bold: true },
    body: ['Here is to many more happy years.', 'lora', '#500724'], ring: '#be185d', ring2: '#fbbf24',
  },
  {
    key: 'congratulations', name: msg('Congratulations'), category: 'celebrate', bg: ['#fefce8', '#fef08a'], art: 'confetti', artColors: ['#ca8a04', '#db2777', '#2563eb', '#16a34a'],
    kicker: ['Hooray', 'lobster', '#a16207'], title: ['Congratulations!', 'baloo-2', '#713f12'], titleStyle: { bold: true },
    body: ['Wishing you every bit of happiness.', 'nunito', '#422006'], ring: '#ca8a04', ring2: '#db2777',
  },
  {
    key: 'get-well', name: msg('Get well'), category: 'celebrate', bg: ['#f0fdfa', '#ccfbf1'], art: 'flowers', artColors: ['#14b8a6', '#fbbf24', '#f9a8d4'],
    kicker: ['Thinking of you', 'caveat', '#0f766e'], title: ['Get Well Soon', 'quicksand', '#134e4a'], titleStyle: { bold: true },
    body: ['Sending warm wishes and good thoughts your way.', 'quicksand', '#042f2e'], ring: '#14b8a6', ring2: '#fbbf24',
  },

  // For your business
  {
    key: 'new-arrivals', name: msg('New arrivals'), category: 'business', bg: ['#111827', ''], art: 'dots', artColors: ['#f472b6', '#a78bfa', '#fbbf24'],
    kicker: ['Just in', 'bebas-neue', '#fbbf24'], title: ['New Arrivals', 'playfair-display', '#ffffff'], titleStyle: { bold: true },
    body: ['Be one of the first to try them.', 'montserrat', '#e5e7eb'], cta: ['Message me for a first look', '#111827', '#f9a8d4'], ring: '#f9a8d4', ring2: '#fbbf24',
  },
  {
    key: 'flash-sale', name: msg('Weekend special'), category: 'business', bg: ['#7c3aed', '#db2777'], art: 'confetti', artColors: ['#fde047', '#ffffff', '#67e8f9'],
    kicker: ['This weekend only', 'bebas-neue', '#fde047'], title: ['Weekend Special', 'fredoka', '#ffffff'], titleStyle: { bold: true, caps: true },
    body: ['Ask me about this weekend’s offer.', 'montserrat', '#ffffff'], ring: '#fde047', ring2: '#ffffff',
  },
  {
    key: 'grand-opening', name: msg('Grand opening'), category: 'business', bg: ['#fff7ed', '#fed7aa'], art: 'confetti', artColors: ['#ea580c', '#2563eb', '#16a34a', '#db2777'],
    kicker: ['Come celebrate', 'shadows-into-light', '#9a3412'], title: ['Grand Opening', 'abril-fatface', '#9a3412'],
    body: ['Say hello and be among the first to see what is new.', 'nunito', '#431407'], cta: ['Save the date', '#ffffff', '#c2410c'], ring: '#ea580c', ring2: '#2563eb',
  },
  {
    key: 'big-sale', name: msg('Big sale'), category: 'business', bg: ['#dc2626', '#991b1b'], art: 'dots', artColors: ['#fde047', '#ffffff', '#fecaca'],
    kicker: ['Limited time', 'bebas-neue', '#fde047'], title: ['Big Sale', 'bebas-neue', '#ffffff'], titleStyle: { caps: true },
    body: ['Great prices on your favorites while supplies last.', 'montserrat', '#fee2e2'], cta: ['Message me to order', '#7f1d1d', '#fde047'], ring: '#fde047', ring2: '#ffffff',
  },
  {
    key: 'giveaway', name: msg('Giveaway'), category: 'business', bg: ['#7c3aed', '#4c1d95'], art: 'stars', artColors: ['#fde047', '#f9a8d4', '#ffffff'],
    kicker: ['Win something special', 'pacifico', '#fde047'], title: ['Giveaway', 'fredoka', '#ffffff'], titleStyle: { bold: true, caps: true },
    body: ['Reply to enter. I will pick a winner soon.', 'nunito', '#ede9fe'], ring: '#fde047', ring2: '#f9a8d4',
  },
  {
    key: 'welcome', name: msg('Welcome'), category: 'business', bg: ['#f0fdf4', '#dcfce7'], art: 'leaves', artColors: ['#16a34a', '#84cc16', '#facc15'],
    kicker: ['Nice to meet you', 'satisfy', '#166534'], title: ['Welcome!', 'baloo-2', '#14532d'], titleStyle: { bold: true },
    body: ['I am so glad you are here. Message me any time.', 'nunito', '#052e16'], cta: ['Say hello', '#ffffff', '#15803d'], ring: '#16a34a', ring2: '#facc15',
  },
  {
    key: 'book-a-time', name: msg('Book a time'), category: 'business', bg: ['#faf5ff', '#f3e8ff'], art: 'sparkles', artColors: ['#9333ea', '#ec4899', '#f59e0b'],
    kicker: ['Time for you', 'dancing-script', '#7e22ce'], title: ['Book Your Visit', 'playfair-display', '#581c87'], titleStyle: { bold: true },
    body: ['Pick a time that works and I will take care of the rest.', 'montserrat', '#3b0764'], cta: ['Message me to book', '#ffffff', '#7e22ce'], ring: '#9333ea', ring2: '#ec4899',
  },
  {
    key: 'back-in-stock', name: msg('Back in stock'), category: 'business', bg: ['#ecfdf5', '#d1fae5'], art: 'dots', artColors: ['#059669', '#10b981', '#f59e0b'],
    kicker: ['Good news', 'caveat', '#047857'], title: ['Back in Stock', 'oswald', '#064e3b'], titleStyle: { bold: true, caps: true },
    body: ['Your favorites are here again. They go quickly.', 'raleway', '#022c22'], cta: ['Ask me to save yours', '#ffffff', '#047857'], ring: '#059669', ring2: '#f59e0b',
  },
  {
    key: 'gift-guide', name: msg('Gift ideas'), category: 'business', bg: ['#fef2f2', '#fee2e2'], art: 'sparkles', artColors: ['#dc2626', '#16a34a', '#f59e0b'],
    kicker: ['Something for everyone', 'great-vibes', '#b91c1c'], title: ['Gift Guide', 'playfair-display', '#7f1d1d'], titleStyle: { bold: true },
    body: ['Ideas at every price, ready to wrap.', 'lora', '#450a0a'], cta: ['Ask me for my picks', '#ffffff', '#b91c1c'], ring: '#b91c1c', ring2: '#16a34a',
  },
  {
    key: 'share-your-thoughts', name: msg('Share your thoughts'), category: 'business', bg: ['#fffbeb', '#fef3c7'], art: 'stars', artColors: ['#f59e0b', '#fbbf24', '#f97316'],
    kicker: ['Your opinion matters', 'satisfy', '#b45309'], title: ['How Did I Do?', 'baloo-2', '#78350f'], titleStyle: { bold: true },
    body: ['A quick note from you helps me so much. Thank you.', 'nunito', '#451a03'], cta: ['Reply with your thoughts', '#ffffff', '#b45309'], ring: '#f59e0b', ring2: '#f97316',
  },
  {
    key: 'refer-a-friend', name: msg('Refer a friend'), category: 'business', bg: ['#eff6ff', '#bfdbfe'], art: 'bubbles', artColors: ['#2563eb', '#38bdf8', '#f472b6'],
    kicker: ['Share the love', 'lobster', '#1d4ed8'], title: ['Bring a Friend', 'fredoka', '#1e3a8a'], titleStyle: { bold: true },
    body: ['Tell me who would love this and I will take good care of them.', 'nunito', '#172554'], cta: ['Message me their name', '#ffffff', '#1d4ed8'], ring: '#2563eb', ring2: '#f472b6',
  },
  {
    key: 'vip-treat', name: msg('VIP treat'), category: 'business', bg: ['#18181b', '#27272a'], art: 'sparkles', artColors: ['#fbbf24', '#d4d4d8', '#ffffff'],
    kicker: ['Just for you', 'cinzel', '#fbbf24'], title: ['VIP Treat', 'abril-fatface', '#ffffff'],
    body: ['A special thank-you for my favorite customers.', 'raleway', '#e4e4e7'], cta: ['Reply to claim yours', '#18181b', '#fbbf24'], ring: '#fbbf24', ring2: '#d4d4d8',
  },
  {
    key: 'tip-of-the-day', name: msg('Quick tip'), category: 'business', bg: ['#fefce8', '#fef9c3'], art: 'dots', artColors: ['#ca8a04', '#65a30d', '#0891b2'],
    kicker: ['Quick tip', 'permanent-marker', '#854d0e'], title: ['Try This Today', 'comfortaa', '#422006'], titleStyle: { bold: true },
    body: ['One small habit that makes a big difference.', 'quicksand', '#422006'], ring: '#ca8a04', ring2: '#0891b2',
  },
  {
    key: 'daily-reminder', name: msg('Daily reminder'), category: 'business', bg: ['#fdf2f8', '#ede9fe'], art: 'petals', artColors: ['#c026d3', '#7c3aed', '#ec4899'],
    kicker: ['Today’s reminder', 'sacramento', '#86198f'], title: ['You Are Doing Great', 'dancing-script', '#581c87'], titleStyle: { bold: true },
    body: ['Take it one step at a time.', 'lora', '#3b0764'], ring: '#c026d3', ring2: '#7c3aed',
  },
  {
    key: 'behind-the-scenes', name: msg('Behind the scenes'), category: 'business', bg: ['#ecfeff', '#cffafe'], art: 'dots', artColors: ['#0891b2', '#f97316'],
    kicker: ['Peek inside', 'caveat', '#0e7490'], title: ['Behind the Scenes', 'montserrat', '#164e63'], titleStyle: { bold: true },
    body: ['See how things come together.', 'nunito', '#083344'], cta: ['Follow along', '#ffffff', '#0e7490'], ring: '#0891b2', ring2: '#f97316',
  },
  {
    key: 'meet-me', name: msg('Meet me'), category: 'business', bg: ['#fff7ed', '#ffedd5'], art: 'flowers', artColors: ['#fb923c', '#f9a8d4', '#fcd34d'],
    kicker: ['A little about me', 'satisfy', '#9a3412'], title: ['Hello, I Am Glad You Are Here', 'merriweather', '#7c2d12'], titleStyle: { bold: true },
    body: ['Ask me anything. I love helping.', 'nunito', '#431407'], ring: '#fb923c', ring2: '#f9a8d4',
  },

  // Looks: the same simple words in different styles
  ...([
    ['minimal-light', msg('Clean and light'), ['#ffffff', ''], 'none', [], '#111827', 'montserrat', '#111827', '#374151', ['#ffffff', '', '#111827'], '#111827', '#9ca3af', false],
    ['minimal-dark', msg('Clean and dark'), ['#0a0a0a', ''], 'none', [], '#ffffff', 'montserrat', '#ffffff', '#d4d4d8', ['#0a0a0a', '', '#ffffff'], '#ffffff', '#71717a', false],
    ['bold-poster', msg('Bold poster'), ['#fde047', '#facc15'], 'dots', ['#111827', '#dc2626'], '#dc2626', 'bebas-neue', '#111827', '#1f2937', ['#fde047', '', '#111827'], '#111827', '#dc2626', true],
    ['retro-sunset', msg('Retro sunset'), ['#fb923c', '#db2777'], 'sparkles', ['#fde68a', '#ffffff'], '#fff7ed', 'lobster', '#ffffff', '#fff1f2', ['#9d174d', '', '#fff1f2'], '#fde68a', '#ffffff', false],
    ['neon-night', msg('Neon night'), ['#0f0a1f', '#1e1b4b'], 'stars', ['#22d3ee', '#e879f9', '#a3e635'], '#22d3ee', 'comfortaa', '#e879f9', '#e0e7ff', ['#0f0a1f', '', '#22d3ee'], '#22d3ee', '#e879f9', true],
    ['watercolor', msg('Watercolor'), ['#fdf2f8', '#e0f2fe'], 'petals', ['#f9a8d4', '#a5b4fc', '#99f6e4'], '#7e22ce', 'dancing-script', '#581c87', '#3b0764', ['#ffffff', '', '#7e22ce'], '#a5b4fc', '#f9a8d4', true],
    ['boho-earth', msg('Boho earth tones'), ['#f5e6d3', '#e7cfae'], 'leaves', ['#c2764f', '#a16207', '#65a30d'], '#7c4a2d', 'amatic-sc', '#5b3a24', '#3f2a1a', ['#ffffff', '', '#5b3a24'], '#c2764f', '#a16207', true],
    ['ocean-breeze', msg('Ocean breeze'), ['#e0f2fe', '#7dd3fc'], 'bubbles', ['#0284c7', '#ffffff'], '#0369a1', 'quicksand', '#0c4a6e', '#082f49', ['#ffffff', '', '#0369a1'], '#0284c7', '#ffffff', true],
    ['classic-elegant', msg('Classic and elegant'), ['#0f172a', '#1e293b'], 'sparkles', ['#e5c07b', '#ffffff'], '#e5c07b', 'cinzel', '#e5c07b', '#e2e8f0', ['#0f172a', '', '#e5c07b'], '#e5c07b', '#e2e8f0', true],
    ['chalkboard', msg('Chalkboard'), ['#1f2937', '#111827'], 'dots', ['#e5e7eb', '#9ca3af'], '#e5e7eb', 'amatic-sc', '#f9fafb', '#e5e7eb', ['#111827', '', '#f9fafb'], '#f9fafb', '#9ca3af', true],
    ['kraft-paper', msg('Kraft paper'), ['#d6b88f', '#c9a574'], 'dots', ['#7c5a35', '#a7824f'], '#3b2a17', 'permanent-marker', '#3b2a17', '#2b1d0f', ['#fff8ec', '', '#3b2a17'], '#3b2a17', '#7c5a35', false],
    ['rainbow-bright', msg('Rainbow bright'), ['#ffffff', '#fef9c3'], 'confetti', ['#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#a855f7'], '#7c3aed', 'baloo-2', '#1d4ed8', '#1e1b4b', ['#ffffff', '', '#7c3aed'], '#ef4444', '#3b82f6', true],
    ['blush-gold', msg('Blush and gold'), ['#fdf2f8', '#fde8ef'], 'sparkles', ['#d4a24c', '#f4b6c2'], '#b45309', 'great-vibes', '#9d174d', '#500724', ['#ffffff', '', '#9d174d'], '#d4a24c', '#f4b6c2', false],
  ] as Array<[string, string, [string, string], Decoration, string[], string, string, string, string, [string, string, string], string, string, boolean]>)
    .map(([key, name, bg, art, artColors, kickerColor, titleFont, titleColor, bodyColor, cta, ring, ring2, bold]): Look => ({
      key, name, category: 'look', bg, art, artColors,
      kicker: ['Something new', titleFont === 'bebas-neue' ? 'bebas-neue' : titleFont, kickerColor],
      title: ['Fresh Finds', titleFont, titleColor], titleStyle: { bold, caps: titleFont === 'bebas-neue' },
      body: ['Pretty things, picked with care. Ask me about them.', key === 'kraft-paper' ? 'nunito' : 'montserrat', bodyColor],
      cta: ['Message me to learn more', cta[0], cta[2]], ring, ring2,
    })),
];

type TextOptions = Partial<Omit<TextElement, 'type' | 'id' | 'parts'>>;

function text(id: string, role: Role, content: string | Part[], box: { x: number; y: number; w: number; h: number }, font: string, size: number, color: string, more: TextOptions = {}): TextElement {
  return {
    type: 'text', id, role, ...box, font, size: Math.max(12, Math.round(size)), color,
    parts: typeof content === 'string' ? [{ type: 'text', text: content }] : content,
    bold: false, align: 'center', uppercase: false, panel: '', ...more,
  };
}

const round = (n: number) => Math.round(n);
/** How big words are drawn, so a square or wide picture is not left with tiny type. */
const scaleOf = (width: number, height: number) => (width > height ? height / 1000 : Math.min(width / 1080, height / 1200));
const asBold = (font: string, wanted: boolean | undefined) => Boolean(wanted && BOLD.has(font));

/** Where words may go on a cover: the part that shows on every screen. */
function region(width: number, height: number, safe?: SafeArea) {
  const s = safe ?? { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
  return { x: round(width * s.x), y: round(height * s.y), w: round(width * s.w), h: round(height * s.h) };
}

/** A post, story, wide picture or sheet of paper: words stacked down the middle. */
function postElements(look: Look, width: number, height: number, safe?: SafeArea): FlyerElement[] {
  const u = scaleOf(width, height);
  const area = safe ? region(width, height, safe) : { x: 0, y: 0, w: width, h: height };
  const boxW = round(Math.min(width * 0.833, 1300));
  const x = round((width - boxW) / 2);
  const top = area.y;
  const at = (fraction: number) => round(top + area.h * fraction);
  const hh = (fraction: number) => round(area.h * fraction);
  const out: FlyerElement[] = [];
  if (look.card) out.push({ type: 'shape', id: 'card', x: round(x + boxW * 0.055), y: at(0.24), w: round(boxW * 0.89), h: hh(0.53), color: look.card, radius: round(40 * u), opacity: 0.92 });
  const inset = look.card ? { x: round(x + boxW * 0.055), w: round(boxW * 0.89) } : { x, w: boxW };
  const { kicker, title, body, cta } = look;
  if (kicker) out.push(text('kicker', 'accent', kicker[0], { ...inset, y: at(0.17), h: hh(0.1) }, kicker[1], 100 * u, kicker[2], { bold: asBold(kicker[1], kicker[1] === 'caveat' || kicker[1] === 'dancing-script') }));
  const titleY = look.card ? at(0.29) : kicker ? at(0.29) : at(0.2);
  out.push(text('title', 'heading', title[0], { ...inset, y: titleY, h: hh(look.card ? 0.2 : kicker ? 0.25 : 0.3) }, title[1], 138 * u, title[2], { bold: asBold(title[1], look.titleStyle?.bold), uppercase: Boolean(look.titleStyle?.caps) }));
  if (look.greeting) {
    const n = look.greeting;
    const parts: Part[] = n.before || n.after || !n.fallback
      ? [{ type: 'phrase', needs: 'first_name', before: n.before, showValue: true, after: n.after, otherwise: n.fallback }]
      : [{ type: 'field', field: 'first_name', fallback: n.fallback }];
    out.push(text('name', 'accent', parts, { ...inset, y: at(look.card ? 0.5 : 0.49), h: hh(0.11) }, n.font, n.size * u, n.color, { bold: asBold(n.font, true) }));
  }
  out.push(text('body', 'body', body[0], { ...inset, y: at(look.greeting ? (look.card ? 0.62 : 0.6) : 0.55), h: hh(look.greeting && !look.card ? 0.19 : 0.16) }, body[1], 50 * u, body[2]));
  if (cta) {
    const w = round(Math.min(boxW * 0.78, 800 * Math.max(u, 0.8)));
    out.push(text('cta', 'body', cta[0], { x: round((width - w) / 2), y: at(0.77), w, h: hh(0.09) }, body[1], 46 * u, cta[1], { bold: asBold(body[1], true), panel: cta[2] }));
  }
  return out;
}

/** A wide strip: a title and one line under it, inside the part every screen shows. */
function coverElements(look: Look, width: number, height: number, safe?: SafeArea): FlyerElement[] {
  const r = region(width, height, safe);
  const second = look.kicker ?? look.body;
  const titleLength = look.title[0].length;
  const titleSize = Math.min(r.h * 0.5, (r.w / (titleLength * 0.58)));
  const secondSize = Math.min(r.h * 0.2, r.w / (second[0].length * 0.52));
  return [
    text('title', 'heading', look.title[0], { x: r.x, y: round(r.y + r.h * 0.1), w: r.w, h: round(r.h * 0.52) }, look.title[1], titleSize, look.title[2], { bold: asBold(look.title[1], look.titleStyle?.bold), uppercase: Boolean(look.titleStyle?.caps) }),
    text('tagline', 'accent', second[0], { x: r.x, y: round(r.y + r.h * 0.66), w: r.w, h: round(r.h * 0.26) }, second[1], secondSize, second[2]),
  ];
}

/** A profile picture: a round photo inside a ring, or just the ring and art for laying over a photo. */
function profileElements(look: Look, size: number, frame: boolean): FlyerElement[] {
  const ring = (id: string, inset: number, border: number, color: string): FlyerElement => ({
    type: 'shape', id, x: round(inset), y: round(inset), w: round(size - inset * 2), h: round(size - inset * 2), color, radius: 0, opacity: 1, kind: 'ellipse', border: round(border), filled: false,
  });
  if (frame) return [ring('ring', 0, size * 0.075, look.ring), ring('ring-inner', size * 0.075, size * 0.02, look.ring2)];
  return [
    { type: 'photo', id: 'photo', x: round(size * 0.1), y: round(size * 0.1), w: round(size * 0.8), h: round(size * 0.8), mediaId: null, radius: size },
    ring('ring', size * 0.07, size * 0.035, look.ring),
  ];
}

const designFor = (look: Look, format: FormatKey, frame: boolean): FlyerDoc => {
  const { width, height, group, ...rest } = FORMATS[format];
  const safe = 'safe' in rest ? (rest.safe as SafeArea) : undefined;
  const elements =
    group === 'profile' ? profileElements(look, width, frame)
    : group === 'cover' ? coverElements(look, width, height, safe)
    : postElements(look, width, height, format === 'story' ? safe : undefined);
  return {
    ...(format === 'portrait' ? {} : { format }),
    background: {
      ...(frame ? { transparent: true } : {}),
      color: look.bg[0], color2: look.bg[1], mediaId: null, wash: 0.4, decoration: look.art, decorationColors: [...look.artColors], seed: 7,
    },
    elements,
  };
};

const translated = (parts: Part[], language: Language): Part[] =>
  parts.map((part) => {
    if (part.type === 'text') return { ...part, text: trFlyer(language, part.text) };
    if (part.type === 'field') return { ...part, fallback: part.fallback ? trFlyer(language, part.fallback) : '' };
    // The only adapting line greets by name; its punctuation differs between languages.
    const [before = '', after = ''] = trFlyer(language, `${part.before}{name}${part.after}`).split('{name}');
    return { ...part, before, after, otherwise: part.otherwise ? trFlyer(language, part.otherwise) : '' };
  });

export interface TemplateOptions {
  format?: FormatKey;
  /** For profile pictures: only the ring and art, with nothing behind them. */
  frame?: boolean;
}

export function flyerTemplates(kit: StyleKit, language: Language = 'en', options: TemplateOptions = {}): FlyerTemplate[] {
  const format = options.format ?? 'portrait';
  const frame = Boolean(options.frame) && FORMATS[format].group === 'profile';
  return LOOKS.map((look) => {
    const doc = designFor(look, format, frame);
    for (const element of doc.elements) if (element.type === 'text') element.parts = translated(element.parts, language);
    const { width, height, group } = FORMATS[format];
    // A signature appears only once the person has written one: no "your name here" can be sent.
    if (kit.signature && (group === 'post' || group === 'print')) {
      const colorOf = doc.elements.find((e): e is TextElement => e.type === 'text' && e.role === 'body' && !e.panel)?.color ?? kit.ink;
      const u = scaleOf(width, height);
      doc.elements.push(text('signature', 'body', kit.signature, { x: round(width * 0.083), y: round(height * 0.882), w: round(width * 0.833), h: round(100 * u) }, kit.bodyFont, 34 * u, colorOf));
    }
    return { key: look.key, name: look.name, category: look.category, doc };
  });
}

export const TEMPLATE_CATEGORIES = Object.keys(CATEGORIES) as TemplateCategory[];

export interface LabelTheme {
  key: string;
  name: string;
  category: TemplateCategory;
  bg: readonly [string, string];
  art: Decoration;
  artColors: readonly string[];
  headingFont: string;
  headingColor: string;
  headingBold: boolean;
  bodyFont: string;
  bodyColor: string;
  /** Used for a line around the edge. */
  ring: string;
}

/** The same looks as the flyers, so labels, flyers and covers can all match. */
export const labelThemes = (): LabelTheme[] =>
  LOOKS.map((look) => ({
    key: look.key, name: look.name, category: look.category, bg: look.bg, art: look.art, artColors: look.artColors,
    headingFont: look.title[1], headingColor: look.title[2], headingBold: asBold(look.title[1], look.titleStyle?.bold),
    bodyFont: look.body[1], bodyColor: look.body[2], ring: look.ring,
  }));
