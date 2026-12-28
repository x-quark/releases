# Contrat de distribution

Ce contrat s’applique à toute application distribuée par `x-quark/releases`, que son code source
vive dans l’organisation `x-quark` ou dans une autre organisation de Max. Les copies installées des
applications en dépendent : une adresse publiée ne change plus.

`scripts/dist.mjs` l’applique et le vérifie ; ce document en est la référence.

## 1. Identifiant d’application

`<app>` identifie l’application dans les noms de releases et les adresses : minuscules, chiffres et
tirets (`rplace`, `x-tools`, `cosmos`), sans segment `-v<chiffre>`. Par défaut, c’est le nom du dépôt
source. Il est unique dans ce dépôt, toutes organisations confondues : en cas de doublon, en convenir
avec Max avant la première publication. Il ne change jamais.

## 2. Release de version `<app>-vX.Y.Z`

| Élément | Règle |
| --- | --- |
| Tag | `<app>-vX.Y.Z`, version SemVer stable, sans préversion |
| Titre | `<Nom> X.Y.Z` |
| Notes | Section de la version dans le journal des versions de l’application, en français. Pour une diffusion directe sans promotion, la langue publique du projet est admise avec l’accord de Max sur ce corps exact. |
| Fichiers | Installeurs et paquets sous leur nom versionné, signatures de mise à jour (`.sig`), manifestes, `SHA256SUMS.txt` |
| Latest | Jamais demandé (`--latest=false`) |

`SHA256SUMS.txt` couvre tous les autres fichiers de la release ; l’outil le génère s’il n’est pas
fourni. Une release de version publiée ne change plus : un fichier faux se corrige en publiant une
nouvelle version.

### Diffusion directe sans promotion

`publish-version` publie uniquement `<app>-vX.Y.Z` dans `x-quark/releases`, avec les fichiers versionnés
et `SHA256SUMS.txt`. Une approbation explicite porte sur l’empreinte du plan de l’essai à blanc,
qui lie le dépôt qualifié par `github.com`, le tag, le titre, les notes et la liste des fichiers
avec leurs tailles et empreintes.
La publication exige cette empreinte via `--expected-plan-sha256` et refuse tout écart avant
d’interroger GitHub.
Aucun `--stable`, `--manifest` ou `latest.json` n’entre dans cette opération. Les liens de téléchargement
sont les adresses versionnées du §4. La release permanente `<app>`, ses noms fixes et son manifeste
restent inchangés. Le tag source de l’application est conservé dans le reçu de provenance de l’opérateur.

Chaque actif autre que `SHA256SUMS.txt` contient la version complète `X.Y.Z` du tag dans son nom.
Ce segment peut être précédé de `v`. Ses bornes sont le début ou la fin du nom, ou l’un des caractères
`-`, `_` et `.`. Une suite numérique plus longue ne compte pas comme un segment de version.

`SHA256SUMS.txt` couvre exactement ces actifs. Chaque ligne donne le nom de fichier sans chemin et
l’empreinte des octets de cet actif. Les lignes malformées, les doublons, les fichiers hors inventaire
et les empreintes fausses sont refusés. Le plan approuvé inclut la copie canonique, triée par nom,
avec les empreintes en minuscules et des fins de ligne LF. Le contrôle compare le téléchargement
du fichier de sommes à l’inventaire public et vérifie aussi son format canonique.

L’outil ajoute le commentaire HTML réservé `<!-- x-quark-dist: version-only -->` à la fin des notes.
Le corps des notes approuvé est vérifié séparément du commentaire généré. Le commentaire décrit
le mode de publication initial et reste dans les notes de la release figée. L’audit vérifie les sommes
de la version directe. Une promotion après diffusion directe exige une procédure séparée et
approuvée. `publish` refuse de reprendre la même release version seule.

## 3. Canal `<app>`

| Élément | Règle |
| --- | --- |
| Tag | `<app>`, créé à la première publication avec canal ; jamais supprimé, renommé ni déplacé |
| Titre | `<Nom> X.Y.Z (dernière version)` |
| Fichiers à nom fixe | Copies exactes de fichiers de la dernière version, sans numéro de version dans le nom |
| Manifestes | Copies exactes pour `publish` ; après une promotion séparée, un manifeste peut exister seulement sur le canal et désigner les paquets et signatures de la release versionnée figée |
| Notes | Générées : liens vers la version, l’historique et les téléchargements permanents |

Lorsqu’une version directe coexiste avec un canal, le contrôle résout la version réellement servie
à partir des manifestes et téléchargements publics. Un canal composé uniquement de fichiers fixes
doit permettre un rapprochement unique par leurs empreintes. Les liens fixes historiques restent
accessibles. Si une version directe plus récente pourrait déjà être servie et que cette référence
est absente ou incohérente, l’outil refuse la publication qui risquerait un recul.

Noms fixes recommandés : `<Nom>-setup.exe` pour l’installeur Windows, `<Nom>-android.apk` pour
Android. Un nom fixe est un lien permanent : il se choisit une fois. Un fichier du canal qui ne fait
plus partie des publications reste en place, pour ne casser aucun lien.

Adresses permanentes :

| Usage | Adresse |
| --- | --- |
| Téléchargement | `https://github.com/x-quark/releases/releases/download/<app>/<NomFixe>` |
| Mises à jour | `https://github.com/x-quark/releases/releases/download/<app>/latest.json` |
| Historique | `https://github.com/x-quark/releases/releases?q=<app>` |

## 4. Manifeste de mise à jour

Format statique du plugin de mise à jour de Tauri (`version`, `notes`, `pub_date`, `platforms`),
JSON UTF-8 sans BOM. Une application peut y ajouter ses propres champs, par exemple `versionCode`
pour Android.

- `version` est la version publiée.
- Chaque plateforme porte sa `signature` : le contenu du fichier `.sig`.
- Chaque `url` est l’adresse publique d’un fichier de la release de version :
  `https://github.com/x-quark/releases/releases/download/<app>-vX.Y.Z/<fichier>`.

Interdits dans un manifeste : une adresse `api.github.com` (60 requêtes par heure sans jeton), une
adresse de dépôt privé, une adresse vers le canal ou vers une autre version.

## 5. Signature et clés

- Chaque application a sa propre clé de mise à jour (minisign).
- La clé publique est dans la configuration de l’application ; la clé privée reste hors de tout
  dépôt, sur la machine de publication, et doit être sauvegardée : la perdre arrête les mises à jour
  de toutes les installations.
- Aucune application n’embarque ni ne demande de jeton GitHub pour se mettre à jour.
- L’application vérifie la signature avant d’installer : un fichier modifié dans ce dépôt serait
  refusé.

## 6. Ordre de publication

L’opération `publish` comprend la mise à jour du canal dans cet ordre.

1. Release de version complète, `SHA256SUMS.txt` compris.
2. Fichiers à nom fixe du canal.
3. Manifestes du canal, en dernier : ils n’annoncent jamais un fichier absent.
4. Titre et notes du canal.

Un canal ne revient jamais à une version plus ancienne. Le remplacement d’un fichier du canal le rend
indisponible quelques secondes : une application traite un échec de lecture du manifeste comme
« pas de mise à jour » et réessaie plus tard, sans afficher d’erreur.

## 7. Dans le dépôt de l’application

- Tag `vX.Y.Z` (ou le préfixe propre au dépôt) sur le commit publié.
- Journal des versions, dont la section de la version sert de notes.
- Lien de téléchargement permanent dans `README.md` et `README.fr.md`.
- Endpoint du canal et clé publique dans la configuration de mise à jour.
- Une archive privée des builds dans le dépôt de l’application est permise, jamais à la place de la
  distribution publique.

## 8. Catalogue

Toute application qui a un canal a sa ligne dans le catalogue de `README.md` et de `README.fr.md`,
avec son lien de téléchargement permanent. `node scripts/dist.mjs check` le vérifie.

## 9. Évolution du contrat

Un changement de ce contrat passe par une PR de ce dépôt, avec l’accord de Max, et reste compatible
avec les applications déjà installées : il ajoute, il ne déplace pas d’adresse. Les options de
`scripts/dist.mjs` suivent la même règle.
