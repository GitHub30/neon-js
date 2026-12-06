/**
 * Built-in public-domain karaoke songs with accurate MIDI pitch bars,
 * chord progressions (for Web Audio backing synth), and time-synced ruby lyrics.
 *
 * MIDI reference: C4=60, D4=62, E4=64, F4=65, G4=67, A4=69, B4=71, C5=72, D5=74, E5=76
 */

function buildSongFromMeasures({ id, title, titleEn, artist, bpm, timeSig = 4, countInSec = 2.0, notes, lyrics, chords }) {
  const beatSec = 60 / bpm;
  const compiledNotes = notes.map(([startBeat, durBeats, midi, text = '']) => ({
    start: Number((countInSec + startBeat * beatSec).toFixed(3)),
    duration: Number((durBeats * beatSec).toFixed(3)),
    end: Number((countInSec + (startBeat + durBeats) * beatSec).toFixed(3)),
    midi,
    text,
  }));

  const compiledLyrics = lyrics.map((line) => ({
    start: Number((countInSec + line.startBeat * beatSec).toFixed(3)),
    end: Number((countInSec + line.endBeat * beatSec).toFixed(3)),
    text: line.text,
    rubyHtml: line.rubyHtml || line.text,
  }));

  const compiledChords = chords.map(([startBeat, durBeats, midiNotes]) => ({
    start: Number((countInSec + startBeat * beatSec).toFixed(3)),
    duration: Number((durBeats * beatSec).toFixed(3)),
    notes: midiNotes,
  }));

  const lastEnd = Math.max(
    ...compiledNotes.map((n) => n.end),
    ...compiledLyrics.map((l) => l.end),
  );
  const durationSec = Math.ceil(lastEnd + 2.0);
  const measureSec = beatSec * timeSig;

  return {
    songId: id,
    source: 'preset',
    title,
    titleEn,
    artist,
    bpm,
    timeSig,
    countInSec,
    measureSec,
    durationSec,
    notes: compiledNotes,
    lyrics: compiledLyrics,
    chords: compiledChords,
  };
}

export const PRESET_SONGS = [
  // 1. Happy Birthday to You (featured in reference image 1!)
  buildSongFromMeasures({
    id: 'preset:happy-birthday',
    title: 'ハッピー・バースデイ・トゥ・ユー',
    titleEn: 'Happy Birthday to You',
    artist: 'Traditional',
    bpm: 100,
    timeSig: 3,
    countInSec: 2.0,
    notes: [
      // Phrase 1: Happy Birthday to you
      [0, 0.75, 62, 'ハッ'], [0.75, 0.25, 62, 'ピー'], [1, 1.0, 64, 'バー'], [2, 1.0, 62, 'スデイ'],
      [3, 1.0, 67, 'トゥ'], [4, 2.0, 66, 'ユー'],
      // Phrase 2: Happy Birthday to you
      [6, 0.75, 62, 'ハッ'], [6.75, 0.25, 62, 'ピー'], [7, 1.0, 64, 'バー'], [8, 1.0, 62, 'スデイ'],
      [9, 1.0, 69, 'トゥ'], [10, 2.0, 67, 'ユー'],
      // Phrase 3: Happy Birthday dear friend
      [12, 0.75, 62, 'ハッ'], [12.75, 0.25, 62, 'ピー'], [13, 1.0, 74, 'バー'], [14, 1.0, 71, 'スデイ'],
      [15, 1.0, 67, 'ディア'], [16, 1.0, 66, 'フレ'], [17, 1.5, 64, 'ンド'],
      // Phrase 4: Happy Birthday to you
      [19, 0.75, 72, 'ハッ'], [19.75, 0.25, 72, 'ピー'], [20, 1.0, 71, 'バー'], [21, 1.0, 67, 'スデイ'],
      [22, 1.0, 69, 'トゥ'], [23, 2.5, 67, 'ユー'],
      // Repeat verse (octave/harmony warmth)
      [27, 0.75, 62, 'ハッ'], [27.75, 0.25, 62, 'ピー'], [28, 1.0, 64, 'バー'], [29, 1.0, 62, 'スデイ'],
      [30, 1.0, 67, 'トゥ'], [31, 2.0, 66, 'ユー'],
      [33, 0.75, 62, 'ハッ'], [33.75, 0.25, 62, 'ピー'], [34, 1.0, 64, 'バー'], [35, 1.0, 62, 'スデイ'],
      [36, 1.0, 69, 'トゥ'], [37, 2.5, 67, 'ユー'],
    ],
    lyrics: [
      { startBeat: 0, endBeat: 6, text: 'ハッピー・バースデイ トゥ・ユー' },
      { startBeat: 6, endBeat: 12, text: 'ハッピー・バースデイ トゥ・ユー' },
      { startBeat: 12, endBeat: 18.8, text: 'ハッピー・バースデイ ディア フレンド' },
      { startBeat: 19, endBeat: 26, text: 'ハッピー・バースデイ トゥ・ユー' },
      { startBeat: 27, endBeat: 33, text: 'ハッピー・バースデイ トゥ・ユー' },
      { startBeat: 33, endBeat: 40, text: 'ハッピー・バースデイ トゥ・ユー' },
    ],
    chords: [
      [1, 3, [55, 59, 62]], [4, 6, [50, 54, 57, 60]], [10, 3, [55, 59, 62]],
      [13, 3, [55, 59, 62]], [16, 3, [48, 52, 55]], [19, 3, [55, 59, 62]],
      [22, 1, [50, 54, 57]], [23, 4, [55, 59, 62]],
      [28, 3, [55, 59, 62]], [31, 6, [50, 54, 57, 60]], [37, 4, [55, 59, 62]],
    ],
  }),

  // 2. Nanatsu no Ko / 七つの子 (featured in reference image 2 & 3!)
  buildSongFromMeasures({
    id: 'preset:nanatsu-no-ko',
    title: '七つの子',
    titleEn: 'Nanatsu no Ko (Seven Baby Crows)',
    artist: '童謡 (本居長世)',
    bpm: 88,
    timeSig: 4,
    countInSec: 2.0,
    notes: [
      // カラス なぜなくの
      [0, 1.0, 64, 'カ'], [1, 0.5, 62, 'ラ'], [1.5, 1.5, 60, 'ス'],
      [3, 1.0, 62, 'な'], [4, 0.5, 64, 'ぜ'], [4.5, 0.5, 67, 'な'], [5, 0.5, 69, 'く'], [5.5, 1.5, 67, 'の'],
      // カラスは やまに
      [8, 1.0, 69, 'カ'], [9, 0.5, 69, 'ラ'], [9.5, 0.5, 72, 'ス'], [10, 1.0, 69, 'は'],
      [11, 1.0, 67, 'や'], [12, 1.0, 64, 'ま'], [13, 2.0, 62, 'に'],
      // かわいい ななつの
      [16, 1.0, 64, 'か'], [17, 0.5, 67, 'わ'], [17.5, 0.5, 69, 'い'], [18, 1.0, 67, 'い'],
      [19, 1.0, 64, 'な'], [20, 0.5, 62, 'な'], [20.5, 0.5, 60, 'つ'], [21, 1.5, 62, 'の'],
      // こがある からよ
      [23.5, 0.5, 64, 'こ'], [24, 1.0, 67, 'が'], [25, 0.5, 69, 'あ'], [25.5, 0.5, 67, 'る'],
      [26, 1.0, 64, 'か'], [27, 0.5, 62, 'ら'], [27.5, 2.5, 60, 'よ'],
      // まるいめをした いいこだよ (from image 2!)
      [31, 0.75, 64, 'ま'], [31.75, 0.75, 67, 'る'], [32.5, 0.75, 69, 'い'], [33.25, 0.75, 67, 'め'],
      [34, 0.75, 64, 'を'], [34.75, 0.75, 62, 'し'], [35.5, 1.5, 60, 'た'],
      [37.5, 0.75, 62, 'い'], [38.25, 0.75, 64, 'い'], [39, 1.0, 67, 'こ'], [40, 1.0, 64, 'だ'], [41, 2.5, 60, 'よ'],
    ],
    lyrics: [
      { startBeat: 0, endBeat: 7.5, text: 'カラス なぜなくの', rubyHtml: 'カラス なぜ<ruby>鳴<rt>な</rt></ruby>くの' },
      { startBeat: 8, endBeat: 15.5, text: 'カラスは やまに', rubyHtml: 'カラスは <ruby>山<rt>やま</rt></ruby>に' },
      { startBeat: 16, endBeat: 23, text: 'かわいい ななつの', rubyHtml: 'かわいい <ruby>七<rt>なな</rt></ruby>つの' },
      { startBeat: 23.5, endBeat: 30.5, text: 'こがある からよ', rubyHtml: '<ruby>子<rt>こ</rt></ruby>がある からよ' },
      { startBeat: 31, endBeat: 43.5, text: 'まるいめをした いいこだよ', rubyHtml: 'まるい<ruby>目<rt>め</rt></ruby>をした いい<ruby>子<rt>こ</rt></ruby>だよ' },
    ],
    chords: [
      [0, 4, [48, 52, 55]], [4, 4, [48, 55, 60]], [8, 4, [53, 57, 60]], [12, 4, [55, 59, 62]],
      [16, 4, [48, 52, 55]], [20, 4, [50, 55, 59]], [24, 4, [53, 57, 60]], [28, 3, [48, 52, 55]],
      [31, 4, [48, 52, 55]], [35, 4, [55, 59, 62]], [39, 5, [48, 52, 55]],
    ],
  }),

  // 3. Sakura Sakura / さくらさくら (Classic Japanese pentatonic — awesome for Kobushi & Vibrato!)
  buildSongFromMeasures({
    id: 'preset:sakura-sakura',
    title: 'さくらさくら',
    titleEn: 'Sakura Sakura (Cherry Blossoms)',
    artist: '日本古謡',
    bpm: 84,
    timeSig: 4,
    countInSec: 2.0,
    notes: [
      // さくら さくら
      [0, 1.0, 69, 'さ'], [1, 1.0, 69, 'く'], [2, 2.0, 71, 'ら'],
      [4, 1.0, 69, 'さ'], [5, 1.0, 69, 'く'], [6, 2.0, 71, 'ら'],
      // のやまも さとも
      [8, 1.0, 69, 'の'], [9, 1.0, 71, 'や'], [10, 1.0, 72, 'ま'], [11, 1.0, 71, 'も'],
      [12, 1.0, 69, 'さ'], [13, 0.5, 71, 'と'], [13.5, 0.5, 69, 'も'], [14, 2.0, 65, 'も'],
      // みわたす かぎり
      [16, 1.0, 64, 'み'], [17, 1.0, 60, 'わ'], [18, 1.0, 64, 'た'], [19, 1.0, 65, 'す'],
      [20, 1.0, 64, 'か'], [21, 0.5, 64, 'ぎ'], [21.5, 0.5, 60, 'り'], [22, 2.0, 59, 'り'],
      // かすみか くもか
      [24, 1.0, 69, 'か'], [25, 1.0, 71, 'す'], [26, 1.0, 72, 'み'], [27, 1.0, 71, 'か'],
      [28, 1.0, 69, 'く'], [29, 0.5, 71, 'も'], [29.5, 0.5, 69, 'か'], [30, 2.0, 65, 'か'],
      // さくら さくら いざや みに行かん
      [32, 1.0, 69, 'さ'], [33, 1.0, 69, 'く'], [34, 2.0, 71, 'ら'],
      [36, 1.0, 69, 'さ'], [37, 1.0, 69, 'く'], [38, 2.0, 71, 'ら'],
      [40, 1.0, 64, 'み'], [41, 1.0, 65, 'に'], [42, 1.0, 69, 'ゆ'], [43, 1.0, 65, 'か'], [44, 2.5, 64, 'ん'],
    ],
    lyrics: [
      { startBeat: 0, endBeat: 8, text: 'さくら さくら', rubyHtml: '<ruby>桜<rt>さくら</rt></ruby> <ruby>桜<rt>さくら</rt></ruby>' },
      { startBeat: 8, endBeat: 16, text: 'のやまも さとも', rubyHtml: '<ruby>野山<rt>のやま</rt></ruby>も <ruby>里<rt>さと</rt></ruby>も' },
      { startBeat: 16, endBeat: 24, text: 'みわたす かぎり', rubyHtml: '<ruby>見渡<rt>みわた</rt></ruby>す かぎり' },
      { startBeat: 24, endBeat: 32, text: 'かすみか くもか', rubyHtml: '<ruby>霞<rt>かすみ</rt></ruby>か <ruby>雲<rt>くも</rt></ruby>か' },
      { startBeat: 32, endBeat: 46.5, text: 'さくら さくら みにゆかん', rubyHtml: '<ruby>桜<rt>さくら</rt></ruby> <ruby>桜<rt>さくら</rt></ruby> <ruby>見<rt>み</rt></ruby>にゆかん' },
    ],
    chords: [
      [0, 8, [52, 57, 64]], [8, 8, [53, 57, 60]], [16, 8, [52, 57, 59]],
      [24, 8, [53, 57, 60]], [32, 8, [52, 57, 64]], [40, 7, [52, 57, 64]],
    ],
  }),

  // 4. Furusato / 故郷 (ふるさと)
  buildSongFromMeasures({
    id: 'preset:furusato',
    title: '故郷 (ふるさと)',
    titleEn: 'Furusato (My Homeland)',
    artist: '文部省唱歌 (岡野貞一)',
    bpm: 90,
    timeSig: 3,
    countInSec: 2.0,
    notes: [
      // うさぎおいし かのやま
      [0, 1.0, 60, 'う'], [1, 1.0, 60, 'さ'], [2, 1.0, 60, 'ぎ'],
      [3, 1.5, 62, 'お'], [4.5, 0.5, 64, 'い'], [5, 1.0, 62, 'し'],
      [6, 1.0, 64, 'か'], [7, 1.0, 64, 'の'], [8, 1.0, 65, 'や'], [9, 2.5, 67, 'ま'],
      // こぶなつりし かのかわ
      [12, 1.0, 69, 'こ'], [13, 1.0, 69, 'ぶ'], [14, 1.0, 67, 'な'],
      [15, 1.5, 65, 'つ'], [16.5, 0.5, 64, 'り'], [17, 1.0, 62, 'し'],
      [18, 1.0, 64, 'か'], [19, 1.0, 62, 'の'], [20, 1.0, 60, 'か'], [21, 2.5, 60, 'わ'],
      // ゆめはいまも めぐりて
      [24, 1.0, 67, 'ゆ'], [25, 1.0, 67, 'め'], [26, 1.0, 67, 'は'],
      [27, 1.5, 69, 'い'], [28.5, 0.5, 67, 'ま'], [29, 1.0, 65, 'も'],
      [30, 1.0, 64, 'め'], [31, 1.0, 64, 'ぐ'], [32, 1.0, 62, 'り'], [33, 2.5, 62, 'て'],
      // わすれがたき ふるさと
      [36, 1.0, 60, 'わ'], [37, 1.0, 62, 'す'], [38, 1.0, 64, 'れ'],
      [39, 1.5, 67, 'が'], [40.5, 0.5, 69, 'た'], [41, 1.0, 67, 'き'],
      [42, 1.0, 64, 'ふ'], [43, 1.0, 62, 'る'], [44, 1.0, 62, 'さ'], [45, 3.0, 60, 'と'],
    ],
    lyrics: [
      { startBeat: 0, endBeat: 11.5, text: 'うさぎおいし かのやま', rubyHtml: '<ruby>兎<rt>うさぎ</rt></ruby><ruby>追<rt>お</rt></ruby>いし かの<ruby>山<rt>やま</rt></ruby>' },
      { startBeat: 12, endBeat: 23.5, text: 'こぶなつりし かのかわ', rubyHtml: '<ruby>小鮒<rt>こぶな</rt></ruby><ruby>釣<rt>つ</rt></ruby>りし かの<ruby>川<rt>かわ</rt></ruby>' },
      { startBeat: 24, endBeat: 35.5, text: 'ゆめはいまも めぐりて', rubyHtml: '<ruby>夢<rt>ゆめ</rt></ruby>は<ruby>今<rt>いま</rt></ruby>も めぐりて' },
      { startBeat: 36, endBeat: 48, text: 'わすれがたき ふるさと', rubyHtml: '<ruby>忘<rt>わす</rt></ruby>れがたき <ruby>故郷<rt>ふるさと</rt></ruby>' },
    ],
    chords: [
      [0, 3, [48, 52, 55]], [3, 3, [55, 59, 62]], [6, 6, [48, 52, 55]],
      [12, 3, [53, 57, 60]], [15, 3, [55, 59, 62]], [18, 6, [48, 52, 55]],
      [24, 3, [48, 52, 55]], [27, 3, [53, 57, 60]], [30, 6, [55, 59, 62]],
      [36, 3, [48, 52, 55]], [39, 3, [53, 57, 60]], [42, 3, [55, 59, 62]], [45, 3, [48, 52, 55]],
    ],
  }),

  // 5. Twinkle Twinkle Little Star / きらきら星
  buildSongFromMeasures({
    id: 'preset:twinkle-star',
    title: 'きらきら星 (Twinkle Star)',
    titleEn: 'Twinkle Twinkle Little Star',
    artist: 'Traditional',
    bpm: 104,
    timeSig: 4,
    countInSec: 2.0,
    notes: [
      [0, 1, 60, 'き'], [1, 1, 60, 'ら'], [2, 1, 67, 'き'], [3, 1, 67, 'ら'],
      [4, 1, 69, 'ひ'], [5, 1, 69, 'か'], [6, 2, 67, 'る'],
      [8, 1, 65, 'お'], [9, 1, 65, 'そ'], [10, 1, 64, 'ら'], [11, 1, 64, 'の'],
      [12, 1, 62, 'ほ'], [13, 1, 62, 'し'], [14, 2, 60, 'よ'],
      [16, 1, 67, 'ま'], [17, 1, 67, 'ば'], [18, 1, 65, 'た'], [19, 1, 65, 'き'],
      [20, 1, 64, 'し'], [21, 1, 64, 'て'], [22, 2, 62, 'は'],
      [24, 1, 67, 'み'], [25, 1, 67, 'ん'], [26, 1, 65, 'な'], [27, 1, 65, 'を'],
      [28, 1, 64, 'み'], [29, 1, 64, 'て'], [30, 2, 62, 'る'],
      [32, 1, 60, 'き'], [33, 1, 60, 'ら'], [34, 1, 67, 'き'], [35, 1, 67, 'ら'],
      [36, 1, 69, 'ひ'], [37, 1, 69, 'か'], [38, 2, 67, 'る'],
      [40, 1, 65, 'お'], [41, 1, 65, 'そ'], [42, 1, 64, 'ら'], [43, 1, 64, 'の'],
      [44, 1, 62, 'ほ'], [45, 1, 62, 'し'], [46, 2.5, 60, 'よ'],
    ],
    lyrics: [
      { startBeat: 0, endBeat: 8, text: 'きらきら ひかる / Twinkle twinkle little star' },
      { startBeat: 8, endBeat: 16, text: 'おそらの ほしよ / How I wonder what you are' },
      { startBeat: 16, endBeat: 24, text: 'まばたき しては / Up above the world so high' },
      { startBeat: 24, endBeat: 32, text: 'みんなを みてる / Like a diamond in the sky' },
      { startBeat: 32, endBeat: 40, text: 'きらきら ひかる / Twinkle twinkle little star' },
      { startBeat: 40, endBeat: 48.5, text: 'おそらの ほしよ / How I wonder what you are' },
    ],
    chords: [
      [0, 4, [48, 52, 55]], [4, 2, [53, 57, 60]], [6, 2, [48, 52, 55]],
      [8, 2, [53, 57, 60]], [10, 2, [48, 52, 55]], [12, 2, [55, 59, 62]], [14, 2, [48, 52, 55]],
      [16, 2, [48, 52, 55]], [18, 2, [53, 57, 60]], [20, 2, [48, 52, 55]], [22, 2, [55, 59, 62]],
      [24, 2, [48, 52, 55]], [26, 2, [53, 57, 60]], [28, 2, [48, 52, 55]], [30, 2, [55, 59, 62]],
      [32, 4, [48, 52, 55]], [36, 2, [53, 57, 60]], [38, 2, [48, 52, 55]],
      [40, 2, [53, 57, 60]], [42, 2, [48, 52, 55]], [44, 2, [55, 59, 62]], [46, 3, [48, 52, 55]],
    ],
  }),

  // 6. Auld Lang Syne / 蛍の光
  buildSongFromMeasures({
    id: 'preset:auld-lang-syne',
    title: '蛍の光 (Auld Lang Syne)',
    titleEn: 'Auld Lang Syne',
    artist: 'Scottish Folk',
    bpm: 86,
    timeSig: 4,
    countInSec: 2.0,
    notes: [
      [0, 1.0, 60, 'ほ'], [1, 1.5, 65, 'た'], [2.5, 0.5, 65, 'る'], [3, 1.0, 65, 'の'], [4, 1.0, 69, 'ひ'],
      [5, 1.5, 67, 'か'], [6.5, 0.5, 65, 'り'], [7, 1.0, 67, 'ま'], [8, 1.0, 69, 'ど'],
      [9, 1.5, 65, 'の'], [10.5, 0.5, 65, 'ゆ'], [11, 1.0, 69, 'き'], [12, 1.0, 72, ''],
      [13, 3.0, 74, 'き'],
      [16, 1.0, 74, 'ふ'], [17, 1.5, 72, 'み'], [18.5, 0.5, 69, 'よ'], [19, 1.0, 69, 'む'], [20, 1.0, 65, 'つ'],
      [21, 1.5, 67, 'き'], [22.5, 0.5, 65, 'ひ'], [23, 1.0, 67, 'か'], [24, 1.0, 69, 'さ'],
      [25, 1.5, 65, 'ね'], [26.5, 0.5, 62, 'つ'], [27, 1.0, 62, 'つ'], [28, 1.0, 60, ''],
      [29, 3.5, 65, 'つ'],
    ],
    lyrics: [
      { startBeat: 0, endBeat: 8.8, text: 'ほたるのひかり まどのゆき', rubyHtml: '<ruby>蛍<rt>ほたる</rt></ruby>の<ruby>光<rt>ひかり</rt></ruby> <ruby>窓<rt>まど</rt></ruby>の<ruby>雪<rt>ゆき</rt></ruby>' },
      { startBeat: 9, endBeat: 16, text: 'まどのゆき / Should old acquaintance be forgot' },
      { startBeat: 16, endBeat: 24.8, text: 'ふみよむつきひ かさねつつ', rubyHtml: '<ruby>書<rt>ふみ</rt></ruby><ruby>読<rt>よ</rt></ruby>む<ruby>月日<rt>つきひ</rt></ruby> <ruby>重<rt>かさ</rt></ruby>ねつつ' },
      { startBeat: 25, endBeat: 32.5, text: 'かさねつつ / For auld lang syne' },
    ],
    chords: [
      [1, 4, [53, 57, 60]], [5, 4, [48, 52, 55]], [9, 4, [53, 57, 60]], [13, 4, [50, 53, 58]],
      [17, 4, [53, 57, 60]], [21, 4, [48, 52, 55]], [25, 4, [50, 53, 58]], [29, 4, [53, 57, 60]],
    ],
  }),
];
