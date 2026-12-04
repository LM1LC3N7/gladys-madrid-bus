// -----------------------------------------------------------------------------
// Every text the integration writes, in English and French: the device names
// and texts (in the language of the configuration), the status and the test
// button (both languages, Gladys picks). Times are shown in Madrid time;
// the stop names and destinations stay as the API gives them (Spanish).
// -----------------------------------------------------------------------------

import { TIME_ZONE } from './constants.js';

const TEXTS = {
  en: {
    noDeparture: 'No bus expected',
    nextIn: ({ label, minutes }) => `next: ${label} in ${minutes} min`,
    farNext: ({ label, minutes }) => `next: ${label} in more than ${minutes} min`,
    noNext: ({ clock }) => `No bus expected (read ${clock})`,
    noSecond: ({ clock }) => `No following bus (read ${clock})`,
    departsIn: ({ label, minutes, clock }) => `${label} in ${minutes} min (${clock})`,
    due: ({ label, clock }) => `${label} arriving (${clock})`,
    far: ({ label, minutes, clock }) => `${label} in more than ${minutes} min (read ${clock})`,
    stopDefault: ({ id }) => `Madrid bus stop ${id}`,
    stopNamed: ({ name }) => `${name} (buses)`,
    nextFeature: 'Next bus',
    secondFeature: 'Following bus',
    departuresFeature: 'Buses expected (30 min)',
    summaryFeature: 'Arrivals',
  },
  fr: {
    noDeparture: 'Aucun bus attendu',
    nextIn: ({ label, minutes }) => `prochain : ${label} dans ${minutes} min`,
    farNext: ({ label, minutes }) => `prochain : ${label} dans plus de ${minutes} min`,
    noNext: ({ clock }) => `Aucun bus attendu (lu à ${clock})`,
    noSecond: ({ clock }) => `Aucun bus suivant (lu à ${clock})`,
    departsIn: ({ label, minutes, clock }) => `${label} dans ${minutes} min (${clock})`,
    due: ({ label, clock }) => `${label} à l'approche (${clock})`,
    far: ({ label, minutes, clock }) => `${label} dans plus de ${minutes} min (lu à ${clock})`,
    stopDefault: ({ id }) => `Arrêt de bus de Madrid ${id}`,
    stopNamed: ({ name }) => `${name} (bus)`,
    nextFeature: 'Prochain bus',
    secondFeature: 'Bus suivant',
    departuresFeature: 'Bus attendus (30 min)',
    summaryFeature: 'Passages',
  },
};

export function t(language, key, params = {}) {
  const text = (TEXTS[language] ?? TEXTS.en)[key];
  return typeof text === 'function' ? text(params) : text;
}

function parts(ms) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TIME_ZONE,
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
}

/** The hour and minute in Madrid time, `"21:49"` (device texts). */
export function formatClock(ms) {
  if (!Number.isFinite(ms)) return '?';
  const p = parts(ms);
  return `${p.hour}:${p.minute}`;
}

const MONTHS = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  fr: [
    'janv.',
    'févr.',
    'mars',
    'avr.',
    'mai',
    'juin',
    'juil.',
    'août',
    'sept.',
    'oct.',
    'nov.',
    'déc.',
  ],
};

/** A time in Madrid time: "Dec 4, 21:49 Madrid" / "4 déc., 21 h 49 (heure de Madrid)". */
export function formatTime(ms, language) {
  if (!Number.isFinite(ms)) return '?';
  const p = parts(ms);
  const month = Number(p.month);
  if (language === 'fr') {
    return `${Number(p.day)} ${MONTHS.fr[month - 1]}, ${p.hour} h ${p.minute} (heure de Madrid)`;
  }
  return `${MONTHS.en[month - 1]} ${Number(p.day)}, ${p.hour}:${p.minute} Madrid time`;
}

const ERRORS = {
  stop_invalid: {
    en: 'is not a stop number (digits only, e.g. 62)',
    fr: "n'est pas un numéro d'arrêt (chiffres seulement, ex. 62)",
  },
  lines_invalid: {
    en: 'holds an invalid line (letters and digits only, comma separated, e.g. 27, N26)',
    fr: 'contient une ligne invalide (lettres et chiffres seulement, séparées par des virgules, ex. 27, N26)',
  },
  lines_too_many: { en: 'names more than 8 lines', fr: 'nomme plus de 8 lignes' },
  name_invalid: {
    en: 'is invalid (60 characters at most, no control character)',
    fr: 'est invalide (60 caractères au plus, sans caractère de contrôle)',
  },
  refresh: {
    en: 'must be a whole number of seconds between 30 and 600 (60 used)',
    fr: 'doit être un nombre entier de secondes entre 30 et 600 (60 utilisé)',
  },
  budget: {
    en: 'must be a whole number between 500 and 100000 (10000 used)',
    fr: 'doit être un nombre entier entre 500 et 100000 (10000 utilisé)',
  },
  client_id_invalid: {
    en: 'is not a MobilityLabs client id (letters, digits and dashes): not used',
    fr: "n'est pas un identifiant client MobilityLabs (lettres, chiffres et tirets) : non utilisé",
  },
  pass_key_invalid: {
    en: 'is not a MobilityLabs passKey: not used',
    fr: "n'est pas une passKey MobilityLabs : non utilisée",
  },
  pass_key_missing: {
    en: 'is empty: the client id is not used without it',
    fr: "est vide : l'identifiant client n'est pas utilisé sans elle",
  },
  client_id_missing: {
    en: 'is empty: the passKey is not used without it',
    fr: "est vide : la passKey n'est pas utilisée sans lui",
  },
};

/** "Field stop1_stop is ..." in both languages. */
export function configErrors(errors) {
  const line = (lang) =>
    errors
      .map(
        (e) =>
          `${lang === 'fr' ? 'Le champ' : 'Field'} ${e.field} ${ERRORS[e.code]?.[lang] ?? e.code}`,
      )
      .join('; ');
  return { en: line('en'), fr: line('fr') };
}

const FAILURES = {
  network: { en: 'MobilityLabs could not be reached', fr: 'MobilityLabs injoignable' },
  timeout: {
    en: 'MobilityLabs did not answer in time',
    fr: "MobilityLabs n'a pas répondu à temps",
  },
  rate: {
    en: 'MobilityLabs asked to slow down (429)',
    fr: 'MobilityLabs demande de ralentir (429)',
  },
  server: { en: 'MobilityLabs server error', fr: 'erreur du serveur MobilityLabs' },
  http: { en: 'unexpected answer from MobilityLabs', fr: 'réponse inattendue de MobilityLabs' },
  api_error: {
    en: 'MobilityLabs answered with an error code',
    fr: "MobilityLabs a répondu par un code d'erreur",
  },
  token: {
    en: 'MobilityLabs did not accept a token it had just given',
    fr: "MobilityLabs n'a pas accepté un jeton qu'il venait de donner",
  },
  format: { en: 'MobilityLabs answer not readable', fr: 'réponse de MobilityLabs illisible' },
  too_big: { en: 'MobilityLabs answer too large', fr: 'réponse de MobilityLabs trop grande' },
  unreadable: {
    en: 'MobilityLabs sends arrivals that cannot be read (its format may have changed), nothing published',
    fr: 'MobilityLabs envoie des passages illisibles (son format a peut-être changé), rien publié',
  },
  no_date: {
    en: 'the MobilityLabs answer carries no usable time, nothing published',
    fr: "la réponse de MobilityLabs n'a pas d'heure utilisable, rien publié",
  },
  stale: {
    en: 'the time inside the MobilityLabs answer is far from its Date (old copy), nothing published',
    fr: 'l’heure dans la réponse de MobilityLabs est loin de sa date (vieille copie), rien publié',
  },
  clock: {
    en: 'the time of the MobilityLabs answer differs from the clock of this machine (set the clock of the machine, or a cache serves an old answer): nothing published',
    fr: "l'heure de la réponse de MobilityLabs diffère de l'horloge de cette machine (réglez l'horloge de la machine, ou un cache sert une vieille réponse) : rien publié",
  },
  stop_error: {
    en: 'MobilityLabs gave an error for this stop: check its number (asked again in 30 min)',
    fr: 'MobilityLabs a renvoyé une erreur pour cet arrêt : vérifiez son numéro (redemandé dans 30 min)',
  },
  stop_unchecked: {
    en: 'no bus expected, and MobilityLabs has not named this stop yet: nothing published',
    fr: "aucun bus attendu, et MobilityLabs n'a pas encore nommé cet arrêt : rien publié",
  },
  no_credentials: {
    en: 'no MobilityLabs client id and passKey in the configuration',
    fr: "pas d'identifiant client ni de passKey MobilityLabs dans la configuration",
  },
  refused: {
    en: 'MobilityLabs refused the client id and passKey: nothing is sent with them until they change or the button "Show the last read / retry the login" succeeds',
    fr: "MobilityLabs a refusé l'identifiant client et la passKey : plus rien n'est envoyé avec eux tant qu'ils ne changent pas ou que le bouton « Voir la dernière lecture / réessayer la connexion » ne réussit pas",
  },
  quota: {
    en: 'MobilityLabs says the daily limit of the application is reached',
    fr: "MobilityLabs dit que la limite quotidienne de l'application est atteinte",
  },
  budget: {
    en: 'the daily budget is spent (setting "Daily budget")',
    fr: 'le budget quotidien est épuisé (réglage « Budget quotidien »)',
  },
  paused: { en: 'not read (pause)', fr: 'non lu (pause)' },
};

export function failure(kind, status, lang) {
  const text = FAILURES[kind]?.[lang] ?? FAILURES.http[lang];
  const full = status && ['http', 'server'].includes(kind) ? `${text} (HTTP ${status})` : text;
  return full.charAt(0).toUpperCase() + full.slice(1);
}

/** The bilingual messages of the status and the test button. */
export const M = {
  starting: {
    en: 'Starting: the first read of MobilityLabs comes shortly.',
    fr: 'Démarrage : la première lecture de MobilityLabs arrive sous peu.',
  },
  configRetry: ({ seconds }) => ({
    en: `The configuration could not be read from Gladys; next try in ${seconds} s.`,
    fr: `La configuration n'a pas pu être lue dans Gladys ; nouvel essai dans ${seconds} s.`,
  }),
  noWatch: {
    en: 'No valid stop: fill in the number of a bus stop (e.g. 62).',
    fr: "Aucun arrêt valide : renseignez le numéro d'un arrêt de bus (ex. 62).",
  },
  busy: {
    en: 'A read is in progress: press again in a few seconds.',
    fr: 'Une lecture est en cours : appuyez de nouveau dans quelques secondes.',
  },
  tooSoon: {
    en: 'The last login try was less than 30 s ago: press again later.',
    fr: 'Le dernier essai de connexion date de moins de 30 s : réessayez plus tard.',
  },
};

/** The device name: the name typed, else the name given by the API, else its number. */
export function watchLabel(watch, language, name = null) {
  if (watch.name) return watch.name;
  if (name) return t(language, 'stopNamed', { name });
  return t(language, 'stopDefault', { id: watch.id });
}
