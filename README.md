# Agenda

Calendrier partagé à deux, installable sur téléphone (PWA), utilisable hors ligne.

Les données sont dans un dépôt privé séparé, chiffrées sur le téléphone avant l'envoi :

- `commun.json` : tout ce qui est partagé, chiffré avec le mot de passe partagé ;
- `perso-<id>.json` : événements invisibles, vrais motifs et notes perso, chiffrés avec le mot de passe de chacun.

Clé : PBKDF2-SHA256, 600 000 itérations. Contenu : AES-256-GCM. L'hébergeur voit seulement la taille des fichiers et les dates de modification.

Sans jeton, l'agenda s'utilise aussi en solo : tout reste alors sur le téléphone, avec export et import d'une sauvegarde (non chiffrée).

À savoir :

- chacun peut autoriser la réinitialisation de son mot de passe perso avec le mot de passe partagé : son fichier contient alors aussi une copie (`rescue`) chiffrée avec le partagé, que l'autre peut donc techniquement lire ;
- sans cette option, un mot de passe perso perdu ne se récupère pas ; la désactiver n'efface pas les anciennes copies de l'historique ;
- un événement d'abord partagé puis rendu invisible reste dans l'historique du dépôt, lisible avec le mot de passe partagé ;
- sur le téléphone, les données sont protégées par le verrouillage du téléphone.

Mise à jour : changer `VERSION` dans `sw.js` et `app.js`. Tests : `node --test`.
