# Madrid Bus Departures

Intégration non officielle, sans lien avec EMT Madrid. **Powered by EMT de Madrid** (source des données : EMT Madrid
MobilityLabs, https://mobilitylabs.emtmadrid.es/ ; EMT Madrid : https://www.emtmadrid.es/).

Elle affiche les prochains bus à quatre arrêts de bus de Madrid au plus, lus par l'API officielle MobilityLabs : le
prochain bus et le suivant avec leur heure, le nombre de bus attendus dans les 30 minutes (MobilityLabs estime au plus les deux prochains bus de chaque ligne :
le compteur ne dépasse donc pas deux par ligne), et un résumé par ligne.

Cette intégration n'a **jamais été testée avec de vrais identifiants** : les réponses de MobilityLabs ont été
simulées d'après sa documentation officielle (apidocs.emtmadrid.es) et d'après les réponses que l'API donne sans
compte.

## Ce qu'il faut

1. Un compte gratuit sur le portail MobilityLabs (https://mobilitylabs.emtmadrid.es/).
2. Une application enregistrée dans ce compte (gratuit) : le portail donne son **identifiant client**
   (`X-ClientId`) et sa **passKey**. L'intégration se connecte avec ces deux valeurs seulement (la connexion
   « protected » de MobilityLabs) : l'e-mail et le mot de passe du compte ne sont ni demandés ni utilisés.

Lisez les conditions d'utilisation de MobilityLabs (https://mobilitylabs.emtmadrid.es/sip/terms-of-use) :
l'identifiant est personnel, et l'EMT peut le bloquer en cas d'usage abusif.

## Configuration

- **Identifiant client** et **passKey** : les deux valeurs de votre application. La passKey est gardée par Gladys
  dans sa base, pas réaffichée et envoyée seulement à MobilityLabs. Aucune des deux n'est écrite dans les journaux,
  le statut ou `/data`.
- **Langue** : des noms d'appareils et des textes (les noms d'arrêts et destinations restent en espagnol, comme
  l'API les donne).
- **Intervalle de lecture** : 30 à 600 secondes (60 par défaut). MobilityLabs ne publie pas de fréquence de mise à
  jour de ses estimations ; 30 secondes est l'intervalle le plus court permis.
- **Budget quotidien** : 500 à 100 000 requêtes par jour de Madrid (10 000 par défaut). MobilityLabs accorde
  250 000 appels par jour à une application enregistrée. Chaque arrêt coûte une requête par lecture ; une connexion
  une de plus. Quand les arrêts et l'intervalle ne tiendraient pas dans 90 % du budget, l'intervalle est allongé, et
  le statut le dit.
- **Arrêts de bus 1 à 4** : le numéro d'arrêt affiché sur le poteau (ex. 62), un nom facultatif, et au besoin les
  lignes à garder (ex. `27, N26`).

## Appareils

Un appareil par arrêt, en lecture seule, nommé d'après l'arrêt (ou le nom saisi) :

- **Prochain bus** et **Bus suivant** (textes) : « 27 → PLAZA CASTILLA dans 4 min (21:51) ». Un bus au-delà de
  l'horizon des estimations s'affiche « dans plus de 45 min » (90 pour les lignes de nuit, dont le nom commence
  par N).
- **Bus attendus (30 min)** (compteur) : pour les scènes.
- **Passages** (texte) : l'heure de lecture, puis les minutes par ligne et destination.

Ajoutez les appareils depuis l'onglet **Découverte** de l'intégration.

## Comment elle lit

- Une requête à la fois, à 1 s d'écart au moins ; une requête par arrêt et par lecture.
- Le jeton d'accès donné par la connexion reste en mémoire seulement. Il est renouvelé 30 s avant la fin que
  MobilityLabs a donnée (chaque appel la repousse). Un jeton refusé (HTTP 401, code 80) est renouvelé une fois dans
  la lecture ; un jeton de la même lecture de nouveau refusé met les lectures en pause (ce n'est pas un refus de vos
  identifiants).
- Des identifiants refusés (la connexion a répondu le code 84 quand il a été observé en direct avec un identifiant
  client inconnu ; la documentation officielle ne liste aucun code d'erreur pour la connexion) ne sont plus envoyés tant que vous ne les changez pas,
  ou que le bouton **Voir la dernière lecture / réessayer la connexion** ne réussit pas (une connexion, 30 s au
  moins après la précédente). Après un redémarrage, le refus est reconnu par deux empreintes salées de 8 bits
  gardées dans `/data`, pas par les identifiants eux-mêmes. Tout autre code d'erreur de la connexion n'est pas un
  refus : il met les lectures en pause, avec des pauses qui doublent (jusqu'à 6 heures).
- Un jeton neuf que les arrivées refusent encore met les lectures en pause, et les pauses doublent ; seule une
  lecture réussie des arrivées les remet au plus court. Une connexion seule ne le fait jamais.
- HTTP 429 : une pause de 2 minutes, doublée à chaque nouveau 429, jusqu'à 6 heures, plus longue si `Retry-After`
  le demande. Erreurs du serveur et réponses inattendues : 1 minute, doublée, jusqu'à 6 heures. La pause est
  gardée dans `/data`.
- Quand le compteur quotidien que MobilityLabs donne à la connexion est atteint, les lectures s'arrêtent jusqu'à
  0 h 05, heure de Madrid (une heure au moins).
- Un redémarrage, une reconnexion ou l'enregistrement d'une configuration inchangée ne lit pas plus tôt que
  l'intervalle.
- Une réponse n'est utilisée que si sa `Date` est à moins de 5 minutes de l'horloge de la machine de Gladys et son
  heure propre à moins de 3 minutes de sa `Date` ; sinon rien n'est publié et le statut dit pourquoi.
- Un arrêt vide est publié « aucun bus attendu » seulement une fois que MobilityLabs a nommé l'arrêt (un numéro
  mal saisi ne publie rien). Un arrêt qui reçoit un code d'erreur est redemandé après 30 minutes (deux arrêts qui reçoivent un code d'erreur
  avec le même jeton font jeter ce jeton, et la lecture suivante se reconnecte).
- Une réponse dont un passage est illisible ne publie rien de neuf (le statut le dit) : un bus qui peut être le
  prochain manquerait.

## Statut et bouton

Le statut de l'intégration dit, par arrêt, la dernière lecture et l'échec éventuel, les requêtes du jour, la pause
en cours et la prochaine lecture. Le bouton montre la même chose, et réessaie une fois des identifiants refusés.

EMT Madrid et son logo sont des marques d'Empresa Municipal de Transportes de Madrid, S.A. Cette intégration est non officielle, sans lien avec Empresa Municipal de Transportes de Madrid, S.A. ni approuvée par Empresa Municipal de Transportes de Madrid, S.A.
