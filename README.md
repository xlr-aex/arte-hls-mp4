# ARTE – Téléchargement HLS MP4

Userscript Tampermonkey/Greasemonkey qui détecte les flux HLS des vidéos ARTE et
les ré-multiplexe en un MP4 standard (vidéo + audio), sans réencodage ni perte de qualité.

## Fonctionnalités

- Détection automatique du flux HLS (`arte.tv`, CDN Akamai) via les requêtes réseau de la page.
- Ré-multiplexage ISO BMFF (CMAF/fMP4) : les fragments sont assemblés et les tables MP4
  (`stbl`, `ctts`, `stss`, `edts`…) sont reconstruites à la volée. Le bitstream
  AAC/HEVC n'est pas modifié.
- Choix de la qualité maximale : 1080p, 720p ou 432p.
- Sélection prioritaire de la piste audio française ; l'audio-description est pénorisée dans le classement des pistes.
- Écriture directe sur disque via `showSaveFilePicker` quand le navigateur le permet
  (à défaut, la vidéo est stockée en RAM, avec une limite de 900 Mo).
- Copie du lien du manifeste HLS, progression en temps réel (%, Mo, Mo/s, ETA), annulation.
- Panneau flottant ancré près du lecteur, dans un Shadow DOM isolé.

## Limites assumées

- Flux chiffrés (DRM) : non pris en charge ; le script ne prévoit volontairement aucun déchiffrement.
- Flux live / playlists sans `#EXT-X-ENDLIST` : non pris en charge (VOD uniquement).
- HLS CMAF/fMP4 uniquement, pas de MPEG-TS.
- Playlists avec discontinuités : rejetées.
- Piste audio française obligatoire pour le ré-multiplexage.

## Installation

1. Installer [Tampermonkey](https://www.tampermonkey.net/),
   [Violentmonkey](https://violentmonkey.github.io/) ou Greasemonkey.
2. Créer un nouveau script et coller le contenu de
   [`arte_dl.user.js`](./arte_dl.user.js),
   ou glisser-déposer le fichier dans l'onglet « Utilities » du gestionnaire.
3. Ouvrir une page vidéo ARTE (`https://www.arte.tv/...`), lancer la lecture.
4. Le panneau de téléchargement apparaît près du lecteur dès que le flux HLS est détecté.

## Utilisation

1. Lancer la vidéo sur ARTE pour que le flux HLS soit chargé.
2. Choisir la qualité (1080p / 720p / 432p).
3. Cliquer **⬇ Télécharger** : le navigateur propose l'enregistrement du MP4
   (nommé d'après le titre de la vidéo).
4. **Stop** annule le téléchargement en cours ; **Lien** copie l'URL du manifeste HLS.

## Développement

Le script exporte ses fonctions de parsing/ré-multiplexage (`boxes`, `readTrack`,
`parseSegment`, `makeMovie`, `mdatHeader`, `raw`, `master`, `media`) quand il est
chargé via `require()`/CommonJS, ce qui permet de les tester hors navigateur :

```js
const { boxes, master, media } = require('./arte_dl.user.js');
```

## Avertissement

Ce script ne contourne aucune mesure de protection : les flux chiffrés (DRM) sont
explicitement refusés. Il est destiné à un usage personnel des contenus ARTE librement
diffusés. Respectez les conditions d'utilisation d'ARTE et le droit d'auteur applicable
dans votre pays.

## Licence

[MIT](./LICENSE)
