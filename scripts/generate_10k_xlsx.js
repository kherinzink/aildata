const path = require('path');
const os = require('os');
const XLSX = require('xlsx');

// ============================================================================
// Aildata 10,000-Row Realistic GCJ + VSTACK Synthetic Test Workbook Generator
// Mirrors real spreadsheet structure, native Excel date cells, =TODAY() active
// custody formulas, cross-sheet VSTACK match suffixes, formula artifacts,
// repeat bookings, habeas notes, and locnote/former penpal entries.
// ============================================================================

const TOTAL_ROWS = 10000;
const OUTPUT_PATH = process.argv[2] || path.join(os.homedir(), 'test_10000_v2.xlsx');

const NAME_POOLS = {
  hispanic: {
    firstMale: [
      'CARLOS', 'JUAN', 'JOSE', 'MIGUEL', 'LUIS', 'ALEJANDRO', 'FRANCISCO', 'JORGE', 'DIEGO', 'MATEO',
      'EMMANUEL', 'JESUS', 'ANGEL', 'HECTOR', 'JAVIER', 'FERNANDO', 'RICARDO', 'EDUARDO', 'MARIO', 'ROBERTO',
      'OSCAR', 'MANUEL', 'CRISTIAN', 'RAFAEL', 'RODRIGO', 'SERGIO', 'ANDRES', 'ESTEBAN', 'GONZALO', 'VICTOR',
      'HUGO', 'PEDRO', 'RUBEN', 'SALVADOR', 'RAUL', 'ARTURO', 'IGNACIO', 'GUSTAVO', 'JULIO', 'CESAR',
      'GABRIEL', 'MARCO', 'ALFONSO', 'ADRIAN', 'GUILLERMO', 'RAMON', 'ENRIQUE', 'ARMANDO', 'JAIME', 'ALFREDO'
    ],
    firstFemale: [
      'MARIA', 'GUADALUPE', 'JUANA', 'ANA', 'CARMEN', 'ROSA', 'SOFIA', 'CAMILA', 'VALENTINA', 'ISABELLA',
      'DANIELA', 'GABRIELA', 'MARIANA', 'FERNANDA', 'VALERIA', 'XIMENA', 'LUCIANA', 'NATALIA', 'ELENA', 'CLAUDIA',
      'PATRICIA', 'TERESA', 'LAURA', 'MONICA', 'SILVIA', 'VERONICA', 'ALEJANDRA', 'ADRIANA', 'LETICIA', 'YOLANDA',
      'BEATRIZ', 'GLORIA', 'MARTHA', 'IRENE', 'ROCIO', 'LUCIA', 'CECILIA', 'PAOLA', 'ESPERANZA', 'LORENA'
    ],
    last: [
      'HERNANDEZ', 'GARCIA', 'MARTINEZ', 'LOPEZ', 'GONZALEZ', 'RODRIGUEZ', 'PEREZ', 'SANCHEZ', 'RAMIREZ', 'FLORES',
      'GOMEZ', 'MORALES', 'VAZQUEZ', 'REYES', 'JIMENEZ', 'TORRES', 'DIAZ', 'GUTIERREZ', 'RUIZ', 'MENDOZA',
      'AGUILAR', 'ORTIZ', 'MORENO', 'CASTILLO', 'ALVAREZ', 'ROMERO', 'MENDEZ', 'CHAVEZ', 'RIVERA', 'RAMOS',
      'DOMINGUEZ', 'HERRERA', 'MEDINA', 'CASTRO', 'VARGAS', 'GUZMAN', 'VELAZQUEZ', 'MUNOZ', 'CONTRERAS', 'SALAZAR',
      'DELGADO', 'ORTEGA', 'SILVA', 'GUERRERO', 'ESTRADA', 'SOTO', 'CORTEZ', 'MALDONADO', 'ROJAS', 'NAVARRO'
    ],
    countries: [
      'Mexico', 'MEXICO', 'Guatemala', 'GUATEMALA', 'Honduras', 'El Salvador',
      'Colombia', 'Venezuela', 'Nicaragua', 'Ecuador', 'Cuba', 'Dominican Republic', 'Peru'
    ]
  },
  angloEuro: {
    firstMale: [
      'JAMES', 'JOHN', 'ROBERT', 'MICHAEL', 'WILLIAM', 'DAVID', 'RICHARD', 'JOSEPH', 'THOMAS', 'CHARLES',
      'CHRISTOPHER', 'DANIEL', 'MATTHEW', 'ANTHONY', 'MARK', 'DONALD', 'STEVEN', 'PAUL', 'ANDREW', 'JOSHUA',
      'KENNETH', 'KEVIN', 'BRIAN', 'GEORGE', 'TIMOTHY', 'RONALD', 'EDWARD', 'JASON', 'JEFFREY', 'RYAN'
    ],
    firstFemale: [
      'MARY', 'PATRICIA', 'JENNIFER', 'LINDA', 'ELIZABETH', 'BARBARA', 'SUSAN', 'JESSICA', 'SARAH', 'KAREN',
      'LISA', 'NANCY', 'BETTY', 'MARGARET', 'SANDRA', 'ASHLEY', 'KIMBERLY', 'EMILY', 'DONNA', 'MICHELLE'
    ],
    last: [
      'SMITH', 'JOHNSON', 'WILLIAMS', 'BROWN', 'JONES', 'MILLER', 'DAVIS', 'WILSON', 'ANDERSON', 'TAYLOR',
      'THOMAS', 'MOORE', 'JACKSON', 'MARTIN', 'LEE', 'WHITE', 'HARRIS', 'CLARK', 'LEWIS', 'ROBINSON',
      'KOWALSKI', 'NOWAK', 'SHEVCHENKO', 'BONDARENKO', 'IVANOV', 'PETROV', 'SMIRNOV', 'MUELLER', 'SCHMIDT', 'WEBER'
    ],
    countries: [
      'Ukraine', 'Russia', 'Poland', 'Romania', 'Canada', 'United Kingdom', 'Germany', 'Ireland', 'Moldova'
    ]
  },
  africanCaribbean: {
    firstMale: [
      'CHUKWUMA', 'EMEKA', 'OLUMIDE', 'BABATUNDE', 'KWAME', 'KOFI', 'OSEI', 'MENSAH', 'JUMA', 'OMONDI',
      'KAMAU', 'ABDI', 'FARAH', 'HASSAN', 'MOHAMED', 'BEKELE', 'TADESSE', 'SAMUEL', 'JEAN', 'PIERRE',
      'IBRAHIM', 'MUSA', 'AHMED', 'DIALLO', 'TRAORE', 'KEITA', 'SOW', 'TOURE', 'JACQUES', 'FRANTZ'
    ],
    firstFemale: [
      'CHIOMA', 'NGOZI', 'AMAKA', 'IFEOMA', 'ABENA', 'AKUA', 'AFIA', 'WANJIKU', 'NYAMBURA', 'ACHIENG',
      'AMINA', 'FADUMA', 'ASHA', 'HALIMA', 'ALMAZ', 'TIGIST', 'FATOUMATA', 'MARIAM', 'MARIE', 'NADINE'
    ],
    last: [
      'ADEYEMI', 'OKAFOR', 'BALOGUN', 'MENSAH', 'OWUSU', 'ASANTE', 'OCHIENG', 'MWANGI', 'KIMANI', 'WARSAME',
      'JAMA', 'TESFAYE', 'HAILE', 'TRAORE', 'DIALLO', 'CISSE', 'CAMARA', 'NDIAYE', 'DIOP', 'JEAN-BAPTISTE',
      'PIERRE-LOUIS', 'JOSEPH', 'CHARLES', 'DESIR', 'TOUSSAINT', 'KAMARA', 'BANGURA', 'SESAY', 'KOROMA', 'BARRY'
    ],
    countries: [
      'Haiti', 'HAITI', 'Jamaica', 'Nigeria', 'Ghana', 'Kenya', 'Ethiopia', 'Somalia', 'Cameroon', 'Senegal', 'Guinea'
    ]
  },
  asian: {
    firstMale: [
      'WEI', 'MING', 'JUN', 'HAO', 'CHEN', 'JIAN', 'LEI', 'YANG', 'BO', 'TAO',
      'RAJESH', 'AMIT', 'VIKRAM', 'SURESH', 'RAMESH', 'ARJUN', 'SANJAY', 'DEEPAK', 'MANOJ', 'RAHUL',
      'MINH', 'DUNG', 'TUAN', 'HAI', 'NAM', 'THANG', 'HUNG', 'DUC', 'HOANG', 'QUAN'
    ],
    firstFemale: [
      'MEI', 'YAN', 'FANG', 'JING', 'LI', 'XIU', 'HUA', 'YING', 'TING', 'DAN',
      'PRIYA', 'SUNITA', 'ANANYA', 'DEEPA', 'KAVITA', 'POOJA', 'NEHA', 'RANI', 'SHREYA', 'GEETA',
      'LINH', 'HUONG', 'MAI', 'LAN', 'PHUONG', 'THU', 'TRANG', 'NGOC', 'HOA', 'ANH'
    ],
    last: [
      'WANG', 'LI', 'ZHANG', 'LIU', 'CHEN', 'YANG', 'HUANG', 'ZHAO', 'WU', 'ZHOU',
      'PATEL', 'SHARMA', 'SINGH', 'KUMAR', 'RAO', 'GUPTA', 'VERMA', 'DESHMUKH', 'NAIR', 'CHOUDHURY',
      'NGUYEN', 'TRAN', 'LE', 'PHAM', 'HOANG', 'VU', 'VO', 'DANG', 'BUI', 'DO'
    ],
    countries: [
      'China', 'India', 'Vietnam', 'Philippines', 'Pakistan', 'Bangladesh', 'Nepal', 'Cambodia'
    ]
  }
};

const MIDDLE_INITIALS = ['A.', 'B.', 'C.', 'D.', 'E.', 'F.', 'G.', 'H.', 'J.', 'L.', 'M.', 'N.', 'P.', 'R.', 'S.', 'T.', 'V.', ''];

const AGENCIES = [
  'ICE',
  'ICE ERO',
  'Greene County Sheriff',
  'US Border Patrol',
  'HSI',
  'Springfield PD',
  'Missouri State Highway Patrol',
  'US Marshals Service',
  'Federal BOP Transfer'
];

const PRIOR_FACILITIES = [
  'SteGen',
  'Clay',
  'Chase',
  'Pulaski',
  'Calhoun',
  'Phelps',
  'Butler',
  'Platte',
  'Kay County',
  'Christian County'
];

const DEST_FACILITIES = [
  'Chase',
  'Alexandria Staging',
  'SteGen',
  'Krome',
  'El Paso Processing',
  'Prairieland',
  'Released on Bond',
  'Removed / Deported',
  'ICE Transfer'
];

const CELLS = [
  'Pod A-102', 'Pod A-105', 'Pod A-118', 'Pod A-204',
  'Pod B-101', 'Pod B-112', 'Pod B-208', 'Pod B-219',
  'Pod C-004', 'Pod C-015', 'Pod C-108', 'Pod C-202',
  'Unit D-110', 'Unit D-122', 'Unit D-205',
  'Medical 3', 'Medical 6', 'Holding 2', 'Intake A', 'Admin Seg 1'
];

const CHARGES_POOL = [
  '8 U.S.C. 1325 - Unlawful Entry',
  '8 U.S.C. 1326 - Illegal Reentry',
  'ICE Detainer (Form I-247A)',
  'Administrative Arrest Warrant',
  'NTA - INA 240 Removal Proceedings',
  '8 U.S.C. 1182 - Inadmissible Alien',
  'Operating Motor Vehicle Without License',
  'Failure to Appear - Municipal',
  'Expedited Removal Order (8 U.S.C. 1225)',
  'Reinstatement of Prior Removal (8 U.S.C. 1231)',
  'DWI - First Offense',
  'Possession Controlled Substance'
];

const PENPAL_NAMES = [
  'Hollie', 'Sarah', 'James', 'Brad', 'Tim', 'Susan', 'Tracy', 'Elena', 'David', 'Claire',
  'Hannah', 'Grace', 'Lucas', 'Maya', 'Nora', 'Owen', 'Rachel', 'Samuel', 'Victoria', 'Daniel',
  'Abigail', 'Benjamin', 'Caroline', 'Emily', 'Ethan', 'Gabriel', 'Isaac', 'Julia', 'Katherine', 'Liam',
  'Madelyn', 'Nathan', 'Olivia', 'Patrick', 'Rebecca', 'Sophia', 'Thomas', 'William', 'Zoe', 'Andrew'
];

const HABEAS_NOTES_POOL = [
  'Habeas petition filed - prolonged detention review',
  'Pro bono legal clinic reviewing case for habeas corpus',
  'Bond redetermination hearing requested via counsel',
  'Federal habeas corpus petition pending in W.D. Mo.',
  'Stay of removal motion filed with BIA',
  'Medical vulnerability flagged for legal review'
];

const MATCH_SUFFIX_TEMPLATES = [
  (fac, name) => `${fac} A#match w/ ${name}`,
  (fac, name) => `${fac} FullMatch - ${name}`,
  (fac, name) => `${fac} PartMatch - ${name}`,
  (fac, name) => `${fac} F/LMatch - ${name}`,
  (fac, name) => `${fac} NearMatch w/ ${name}`
];

const UNCLEAR_STRINGS = [
  'Unclear: more than 1 exact name match',
  'Unclear: multiple first/last/dashless matches',
  'Unclear: multiple first/last matches'
];

// Deterministic PRNG for reproducible test datasets
let seed = 20261214;
function rand() {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
}
function randInt(min, max) {
  return Math.floor(rand() * (max - min + 1)) + min;
}
function pick(arr) {
  return arr[randInt(0, arr.length - 1)];
}

function makeExcelDate(utcMs) {
  const d = new Date(utcMs);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function formatMDYY(utcMs) {
  const d = new Date(utcMs);
  return `${d.getUTCMonth() + 1}.${d.getUTCDate()}.${String(d.getUTCFullYear()).slice(-2)}`;
}

function toExcelSerial(utcMs) {
  return Math.floor(utcMs / 86400000) + 25569;
}

const HEADERS = [
  'Name (From Jail Tracker)',           // A
  'Book Date in GCJ',                   // B
  'Jacket #',                           // C
  'ICE Case Number/A#',                 // D
  'Age',                                // E
  'Race',                               // F
  'Sex',                                // G
  'Cell',                               // H
  'Delivering Agency',                  // I
  'Charges',                            // J
  'Departure date (or today)',          // K
  'Days in GCJ',                        // L
  'Days Prior Facility',                // M
  'Came From',                          // N
  'Sent To (or note)',                  // O
  'Duplicate Jacket # (came back?)',    // P
  'Penpal',                             // Q
  'Country',                            // R
  'locnote/former penpal',              // S
  'Judge ordered?',                     // T
  'Decision date?',                     // U
  'Day wait',                           // V
  'Notes for habeas',                   // W
  'new A#',                             // X
  'Sorted'                              // Y
];

const TODAY_MS = Date.UTC(2026, 11, 14); // 2026-12-14
const EARLIEST_BOOK_MS = Date.UTC(2025, 0, 1); // ~2 years of history (tests 1-yr retention + 6-mo trends + census)

// Build ~9,450 unique subjects + ~550 repeat bookings = 10,000 rows
const UNIQUE_SUBJECTS = 9450;
const REPEAT_ROWS = TOTAL_ROWS - UNIQUE_SUBJECTS;

const subjects = [];
for (let i = 0; i < UNIQUE_SUBJECTS; i++) {
  const roll = rand();
  let poolKey = 'hispanic';
  let race = 'H';
  if (roll < 0.68) {
    poolKey = 'hispanic';
    race = 'H';
  } else if (roll < 0.80) {
    poolKey = 'africanCaribbean';
    race = 'B';
  } else if (roll < 0.91) {
    poolKey = 'angloEuro';
    race = rand() < 0.9 ? 'W' : 'B';
  } else {
    poolKey = 'asian';
    race = 'A';
  }

  const pool = NAME_POOLS[poolKey];
  const sex = rand() < 0.84 ? 'M' : 'F';
  const first = sex === 'M' ? pick(pool.firstMale) : pick(pool.firstFemale);
  const mid = pick(MIDDLE_INITIALS);
  let last = pick(pool.last);
  if (poolKey === 'hispanic' && rand() < 0.25) {
    const secondLast = pick(pool.last);
    if (secondLast !== last) last = `${last}-${secondLast}`;
  }
  const name = mid ? `${first} ${mid} ${last}` : `${first} ${last}`;
  const jacket = String(310000 + i);
  const hasANum = rand() < 0.90;
  const aNum = hasANum ? String(200000000 + randInt(100000, 99899999)) : '';
  const age = String(randInt(18, 28) + randInt(0, 22) + (rand() < 0.12 ? randInt(4, 18) : 0));
  const realCountry = pick(pool.countries);

  subjects.push({ name, jacket, aNum, age, race, sex, realCountry });
}

// Pick subjects that will have repeat bookings (2nd stay)
const repeatSubjectIndices = new Set();
while (repeatSubjectIndices.size < REPEAT_ROWS) {
  repeatSubjectIndices.add(randInt(0, UNIQUE_SUBJECTS - 1));
}

const rawRecords = [];

function buildStayRow(subj, stayIndex, isRepeat, prevDepartureMs) {
  const isLatestOfRepeat = isRepeat && stayIndex === 1;
  const isEarlierOfRepeat = isRepeat && stayIndex === 0;

  let bookMs;
  if (stayIndex === 0) {
    // Earlier stays of repeat subjects happen in the first half of the window so stay #2 fits cleanly after
    const maxBook = isEarlierOfRepeat ? TODAY_MS - 120 * 86400000 : TODAY_MS - 1 * 86400000;
    bookMs = EARLIEST_BOOK_MS + Math.floor(rand() * (maxBook - EARLIEST_BOOK_MS));
    // Skew bookings slightly toward recent 12 months for realistic active population & intake velocity
    if (!isEarlierOfRepeat && rand() < 0.45) {
      bookMs = (TODAY_MS - 180 * 86400000) + Math.floor(rand() * (179 * 86400000));
    }
  } else {
    const gapDays = randInt(14, 90);
    bookMs = Math.min(prevDepartureMs + gapDays * 86400000, TODAY_MS - 2 * 86400000);
  }

  // Determine custody status: ~13% currently in custody (mostly recent bookings), never earlier stay of a repeat
  const daysSinceBook = Math.max(0, Math.floor((TODAY_MS - bookMs) / 86400000));
  let isCurrent = false;
  if (!isEarlierOfRepeat) {
    if (daysSinceBook <= 14) isCurrent = rand() < 0.72;
    else if (daysSinceBook <= 45) isCurrent = rand() < 0.36;
    else if (daysSinceBook <= 120) isCurrent = rand() < 0.14;
    else if (daysSinceBook <= 240) isCurrent = rand() < 0.04;
    else isCurrent = rand() < 0.005;
  }

  let depMs = null;
  let depCell = '';
  let daysInGcj = daysSinceBook;

  if (isCurrent) {
    // Realistic Excel mix: 70% =TODAY() formula, 20% blank, 10% "Present"
    const r = rand();
    if (r < 0.70) {
      depCell = { t: 'd', v: makeExcelDate(TODAY_MS), f: 'TODAY()' };
    } else if (r < 0.90) {
      depCell = '';
    } else {
      depCell = 'Present';
    }
  } else {
    const maxStay = isEarlierOfRepeat ? Math.min(75, Math.max(3, daysSinceBook - 30)) : Math.min(240, Math.max(2, daysSinceBook));
    const stayLen = rand() < 0.65 ? randInt(2, Math.min(45, maxStay)) : randInt(2, Math.max(2, maxStay));
    depMs = Math.min(bookMs + stayLen * 86400000, TODAY_MS - 86400000);
    daysInGcj = Math.max(0, Math.floor((depMs - bookMs) / 86400000));
    depCell = { t: 'd', v: makeExcelDate(depMs) };
  }

  const cell = isCurrent ? pick(CELLS) : '';
  const agency = pick(AGENCIES);

  // Charges (~22% charged, ~78% uncharged)
  let charges = '';
  if (rand() < 0.22) {
    if (rand() < 0.72) {
      charges = pick(CHARGES_POOL);
    } else {
      const c1 = pick(CHARGES_POOL);
      let c2 = pick(CHARGES_POOL);
      while (c2 === c1) c2 = pick(CHARGES_POOL);
      charges = `${c1}; ${c2}`;
    }
  }

  // Prior facility & Days Prior (~42% transferred from another facility)
  let cameFrom = '';
  let daysPrior = '';
  let locNote = '';
  if (rand() < 0.42) {
    const baseFac = pick(PRIOR_FACILITIES);
    daysPrior = randInt(1, 95);
    const cfRoll = rand();
    if (cfRoll < 0.55) {
      cameFrom = baseFac;
    } else if (cfRoll < 0.93) {
      cameFrom = pick(MATCH_SUFFIX_TEMPLATES)(baseFac, subj.name);
    } else if (cfRoll < 0.97) {
      cameFrom = pick(UNCLEAR_STRINGS);
    } else {
      cameFrom = '#REF!';
    }

    // locnote/former penpal (VSTACK!Q:Q) with realistic names + formula artifacts
    const lnRoll = rand();
    if (lnRoll < 0.30) {
      locNote = pick(PENPAL_NAMES);
    } else if (lnRoll < 0.38) {
      locNote = `${baseFac} note: requested Spanish materials`;
    } else if (lnRoll < 0.55) {
      locNote = 0; // Excel blank INDEX() artifact
    } else if (lnRoll < 0.60) {
      locNote = pick(UNCLEAR_STRINGS);
    } else if (lnRoll < 0.63) {
      locNote = 'FALSE';
    } else if (lnRoll < 0.65) {
      locNote = '#N/A';
    }
  }

  // Sent To (for departed stays)
  let sentTo = '';
  if (!isCurrent) {
    const stRoll = rand();
    if (stRoll < 0.85) sentTo = pick(DEST_FACILITIES);
    else if (stRoll < 0.90) sentTo = 'None';
    else sentTo = '';
  }

  // Duplicate Jacket # helper column (outputs Excel strings, NOT jacket numbers)
  const dupJacketNote = isLatestOfRepeat ? 'return most recent' : (isEarlierOfRepeat ? 'return later' : '');

  // Active GCJ Penpal (~28% of current stays, ~14% of departed stays)
  let penpal = '';
  const penpalChance = isCurrent ? 0.28 : 0.14;
  if (rand() < penpalChance) {
    penpal = pick(PENPAL_NAMES);
  } else {
    const pArt = rand();
    if (pArt < 0.15) penpal = 'None';
    else if (pArt < 0.18) penpal = '0';
    else penpal = '';
  }

  // Country (mostly real country, ~3.5% VSTACK formula artifacts)
  let countryVal = subj.realCountry;
  const cArt = rand();
  if (cArt < 0.015) countryVal = pick(UNCLEAR_STRINGS);
  else if (cArt < 0.025) countryVal = 0;
  else if (cArt < 0.030) countryVal = 'FALSE';
  else if (cArt < 0.035) countryVal = '#N/A';

  // Judge Ordered & Decision Date & Day Wait
  let judgeOrdered = '';
  let decisionDateCell = '';
  let dayWaitVal = '';

  const totalDays = daysInGcj + (typeof daysPrior === 'number' ? daysPrior : 0);
  const hasRealOrder = !isCurrent ? rand() < 0.72 : rand() < 0.35;

  if (hasRealOrder) {
    const jRoll = rand();
    if (jRoll < 0.42) judgeOrdered = 'Removal';
    else if (jRoll < 0.60) judgeOrdered = 'VolDep';
    else if (jRoll < 0.76) judgeOrdered = 'Pending';
    else if (jRoll < 0.86) judgeOrdered = 'No EOIR';
    else if (jRoll < 0.94) judgeOrdered = 'Old EOIR';
    else judgeOrdered = 'Other';

    if (judgeOrdered === 'Removal' || judgeOrdered === 'VolDep') {
      if (!isCurrent && depMs) {
        const postWait = randInt(2, Math.min(75, Math.max(3, daysInGcj + 20)));
        const decMs = depMs - postWait * 86400000;
        decisionDateCell = { t: 'd', v: makeExcelDate(decMs) };
        dayWaitVal = postWait;
      } else if (isCurrent && daysInGcj >= 10 && rand() < 0.5) {
        const decMs = TODAY_MS - randInt(1, Math.min(40, daysInGcj)) * 86400000;
        decisionDateCell = { t: 'd', v: makeExcelDate(decMs) };
      }
    } else if (judgeOrdered === 'Old EOIR') {
      const oldDecMs = bookMs - randInt(180, 1200) * 86400000;
      decisionDateCell = { t: 'd', v: makeExcelDate(oldDecMs) };
      if (!isCurrent && depMs) {
        dayWaitVal = Math.floor((depMs - oldDecMs) / 86400000);
      }
    }
  } else {
    // Realistic unfilled Excel formula TODO outputs!
    if (!isCurrent && subj.aNum && typeof countryVal === 'string' && !countryVal.startsWith('Unclear') && !countryVal.startsWith('#') && countryVal !== 'FALSE') {
      judgeOrdered = subj.aNum;        // D343 A-number flag
      decisionDateCell = countryVal;   // R343 Country flag
      dayWaitVal = subj.name;          // IFERROR(..., A343) Name fallback
    } else if (subj.aNum && totalDays > 60) {
      judgeOrdered = 'Enter dec date:';
      decisionDateCell = subj.aNum;
      dayWaitVal = subj.name;
    }
  }

  // Habeas Notes (~5.5% genuine habeas notes/PDFs, ~1% artifacts)
  let habeasNote = '';
  const hRoll = rand();
  if (hRoll < 0.035) {
    habeasNote = pick(HABEAS_NOTES_POOL);
  } else if (hRoll < 0.055) {
    habeasNote = `Habeas Filing https://courts.example.org/dockets/wdmo_${subj.jacket}.pdf`;
  } else if (hRoll < 0.060) {
    habeasNote = '#REF!';
  } else if (hRoll < 0.063) {
    habeasNote = 0;
  }

  // Column X ("new A#" helper/QA column — ignored on relational import)
  let newANumHelper = '';
  if (typeof judgeOrdered === 'string' && /^\d+$/.test(judgeOrdered) && typeof habeasNote === 'string' && habeasNote.endsWith('pdf')) {
    newANumHelper = `Habeas Filing - ${subj.name} - ${totalDays} days det'd - ${formatMDYY(bookMs)}--${formatMDYY(depMs || TODAY_MS)} wdmo_${subj.jacket}.pdf`;
  } else if (penpal && penpal !== 'None' && penpal !== '0' && rand() < 0.08) {
    newANumHelper = `${subj.realCountry} - ${subj.aNum || 'please enter'}`;
  }

  // Column Y ("Sorted" visual sort helper — ignored on relational import)
  const sortedScore = isCurrent
    ? daysInGcj
    : Number((-1000000 + toExcelSerial(depMs) + daysInGcj / 10000).toFixed(4));

  return {
    depMs,
    row: [
      subj.name,
      { t: 'd', v: makeExcelDate(bookMs) },
      subj.jacket,
      subj.aNum,
      subj.age,
      subj.race,
      subj.sex,
      cell,
      agency,
      charges,
      depCell,
      daysInGcj,
      daysPrior,
      cameFrom,
      sentTo,
      dupJacketNote,
      penpal,
      countryVal,
      locNote,
      judgeOrdered,
      decisionDateCell,
      dayWaitVal,
      habeasNote,
      newANumHelper,
      sortedScore
    ]
  };
}

for (let i = 0; i < UNIQUE_SUBJECTS; i++) {
  const subj = subjects[i];
  const isRepeat = repeatSubjectIndices.has(i);
  const firstStay = buildStayRow(subj, 0, isRepeat, null);
  rawRecords.push(firstStay.row);
  if (isRepeat) {
    const secondStay = buildStayRow(subj, 1, true, firstStay.depMs);
    rawRecords.push(secondStay.row);
  }
}

// Sort rows descending by the Sorted column (index 24), matching the real GCJ sheet
rawRecords.sort((a, b) => Number(b[24]) - Number(a[24]));

const aoa = [
  ['GCJ Custody & EOIR Master Tracker — Synthetic 10k Test Dataset (v2)', ...Array(HEADERS.length - 1).fill('')],
  HEADERS,
  ...rawRecords
];

const worksheet = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true });

// Format native date cells as MM/DD/YYYY (like real Excel exports)
const dateCols = [1, 10, 20]; // B, K, U
for (let r = 2; r < aoa.length; r++) {
  for (const c of dateCols) {
    const addr = XLSX.utils.encode_cell({ r, c });
    const cell = worksheet[addr];
    if (cell && cell.t === 'd') {
      cell.z = 'mm/dd/yyyy';
    }
  }
}

const workbook = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(workbook, worksheet, 'GCJ_10k_Test');
XLSX.writeFile(workbook, OUTPUT_PATH);

console.log(`Generated ${rawRecords.length.toLocaleString()} rows (${UNIQUE_SUBJECTS.toLocaleString()} unique detainees, ${REPEAT_ROWS.toLocaleString()} repeat stays) -> ${OUTPUT_PATH}`);
