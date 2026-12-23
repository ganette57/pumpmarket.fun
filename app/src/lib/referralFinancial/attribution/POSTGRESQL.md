# Attribution financière : transport PostgreSQL dédié (DEV seulement)

Cette étape ne modifie que le transport de `attributionCommand(action,input)`.
Privy, les routes, les wallets, l'indexeur, les origines, les migrations installées,
Fun Points et PLAY/REAL restent inchangés. Aucun accès DEV/PROD n'est réalisé par les tests.

## Configuration serveur obligatoire

Toutes ces variables sont privées au backend, jamais `NEXT_PUBLIC_` :

| Variable | Exigence |
| --- | --- |
| REFERRAL_PG_HOST | Host exact du transaction pooler DEV, domaine pooler.supabase.com, sans URI |
| REFERRAL_PG_PORT | 6543 |
| REFERRAL_PG_DATABASE | postgres |
| REFERRAL_PG_PROJECT_REF | gvdgsulnogkmtdbwftcs ; autre projet refusé pour cette étape DEV |
| REFERRAL_PG_USER | referral_financial_login_a.gvdgsulnogkmtdbwftcs ; B uniquement pour rotation approuvée |
| REFERRAL_PG_PASSWORD | Secret du LOGIN dédié, provisionné uniquement par l'opérateur |
| REFERRAL_PG_CA_CERT | Certificat(s) CA publics de confiance au format PEM, pas de clé privée |

La CA peut contenir de vrais retours ligne ou des séquences littérales `\n`. Chaque
certificat fourni doit être une CA valide et non expirée. Ne pas désactiver TLS pour
contourner un échec. `rejectUnauthorized: true`, validation du hostname, TLS >=1.2.
Obtenir la CA via la procédure de confiance de l'opérateur, jamais depuis une erreur TLS.

Le transport n'utilise plus `REFERRAL_ATTRIBUTION_VERIFIER_JWT`, les API keys Supabase,
`DATABASE_URL`, une connexion administrative ou un fallback `service_role`.
Les autres modules peuvent toujours utiliser Supabase selon leur architecture existante.
Les overrides ambiants `PGOPTIONS`, `PGREPLICATION`, `PGBINARY`, `NODE_PG_FORCE_NATIVE` et
`NODE_TLS_REJECT_UNAUTHORIZED=0` sont refusés. Aucun fichier `.env`, secret ou certificat
hébergé n'est lu automatiquement par les tests. Aucun changement d'environnement effectué.

## Transactions et pool

Pool `pg` paresseux, max=1 **par instance**, timeout connexion=5s, idle=10s, durée max=60s.
Pas de prepared statement nommé, pas de pipeline. Aucune connexion lors de l'import/build.
Les paramètres sont revalidés à chaque appel : une configuration retirée ne continue pas
à fonctionner grâce au cache. Changement de configuration : ancien pool drainé sans
interrompre les commandes acquises, nouveau pool. Aucun renouvellement de secret automatique.

Chaque commande acquiert un seul client et suit :

1. BEGIN READ COMMITTED ; session_user et current_user doivent être le LOGIN A/B attendu.
2. Délais locaux, search_path=pg_catalog, SET LOCAL ROLE referral_attribution_verifier.
3. Nouvelle vérification d'identité puis unique SELECT SQL paramétré de la commande.
4. COMMIT ou ROLLBACK ; vérifier que current_user est revenu au LOGIN avant réutilisation.

PostgreSQL réinitialise SET LOCAL en fin de transaction. Avec Supavisor transaction mode,
la vérification suivante peut utiliser un autre backend : elle contrôle l'état visible
du frontend, pas l'identité physique du backend précédent. Les tests DEV 03/08 et le
préflight 07 restent la preuve nécessaire des ACL et de la configuration du pooler.
Une connexion au rôle inattendu ou à l'état incertain est détruite, jamais réutilisée.

Les messages métier SQL revus sont conservés avec les statuts 409/404 ; les erreurs de
permission utilisent un message générique 403. Contraintes invalides : 409 générique.
Les erreurs techniques, messages SQL inconnus, détails et secrets sont masqués par 503.
Aucune journalisation de DSN, paramètres, tokens, signatures ou erreurs brutes du pilote.

**Aucun rejeu automatique.** Une perte d'acknowledgement COMMIT, ou un contrôle échoué après
COMMIT, peut correspondre à une commande déjà enregistrée : la réponse est 503, la
connexion est détruite. Ne pas introduire ultérieurement de retry aveugle dans les routes.

## Validation locale et prochaine validation DEV

`tests/referralFinancialPostgres.test.cjs` mocke le pilote : configuration, transactions,
erreurs, cleanup, isolation et cache sans aucun socket. Les autres tests financiers restent
inchangés. Ces tests ne prouvent pas la connexion Node/pg réelle, TLS ou Supavisor.
Le lockfile ajoute uniquement pg/@types et leurs dépendances, sans mise à niveau du reste.

Après autorisation séparée, l'opérateur devra configurer les variables privées hors dépôt
et hors échange avec Codex, puis valider le pilote réel via une sonde dédiée non destructive :
session du LOGIN, transaction READ ONLY, SET LOCAL ROLE, commande avec entrée vide rejetée
avant écriture, ROLLBACK et contrôle de remise à zéro sur deux connexions.
Ne pas utiliser `/enroll` ou `/r/[code]` comme simple test de connexion : ces routes écrivent.
Une telle sonde Node connectée n'est pas exécutée ni activée dans cette étape.

### Lanceur de diagnostic préparé, connexion non exécutée

`app/scripts/referral-financial-dev-probe.cjs` utilise
`createFinancialPostgresPool()` exporté par le même adaptateur. La création du pool
et sa configuration TLS sont communes à l'application et à la sonde ; aucune seconde
implémentation de connexion. La sonde possède son pool pour pouvoir le fermer sans
toucher au pool applicatif. Elle ne modifie pas le chemin des commandes métier.

Commande exacte **à exécuter uniquement après autorisation du test connecté** :

```sh
node --env-file=/Users/gaetleo/.config/funmarket/referral-dev.env /Users/gaetleo/pumpmarket.fun/app/scripts/referral-financial-dev-probe.cjs
```

Node charge ce fichier ; le lanceur ne l'ouvre ni ne l'imprime. La CA doit contenir
le PEM complet, pas le chemin d'un certificat. Utiliser Node >=20.12 pour le PEM
multiligne et les dépendances de développement locales (TypeScript sert uniquement
à charger les modules TS serveur en mémoire, sans émettre de fichiers).
Une variable déjà exportée dans le shell peut prévaloir sur `--env-file` ; utiliser
un terminal opérateur sans overrides PostgreSQL/debug, sans `set -x`, enregistrement
ou inspection de l'environnement. Ne pas envoyer ce fichier dans le chat.

Le LOGIN A et le projet DEV sont imposés. La sonde contrôle le socket TLS autorisé
et TLS >=1.2, le LOGIN effectif, une transaction explicitement READ ONLY, puis le rôle
verifier. L'unique appel RPC contient une action de diagnostic invalide et `{}` :
seul P0001 / `verified Privy DID required` est accepté. Aucun DID, wallet, invite ou
signature réel n'est transmis. Aucun COMMIT n'est exécuté. Toujours ROLLBACK puis
contrôle du rôle initial et fermeture ; client détruit même après un succès.

Sortie : un JSON avec PASS/FAIL/NOT_TESTED pour CONFIGURATION, TLS, LOGIN, READ_ONLY,
TEMPORARY_ROLE, EXPECTED_REJECTION, ROLLBACK, ROLE_RESTORED et CLOSED. Aucun détail
de connexion, certificat, variable, erreur brute ou stack du pilote. Exit code 0
uniquement si tous les contrôles sont PASS ; sinon 1, sans retry ni fallback.
Un FAIL TLS peut aussi correspondre à une connexion impossible : le rapport ne
divulgue volontairement pas les détails techniques.

Validation effectuée : **12 groupes simulés** dans
`tests/referralFinancialDevProbe.test.cjs`, **16 groupes simulés** de non-régression
du transport, plus TypeScript et syntaxe. Aucun fichier privé lu, aucun test réseau.
Les résultats TLS/LOGIN/RLS réels restent NOT TESTED jusqu'à l'autorisation suivante.

La limite PostgreSQL de quatre backends du LOGIN ne représente pas un quota global
des clients frontend Supavisor. Dimensionner les instances/pools avant usage serverless.
Ne pas activer de worker, webhook, commissions ou payouts. L'origine et les challenges
restent figés sur funmarket.app ; le parcours navigateur DEV n'est donc pas encore prêt.

Références : [transactions pg](https://node-postgres.com/features/transactions),
[TLS pg](https://node-postgres.com/features/ssl), [pool pg](https://node-postgres.com/apis/pool).
