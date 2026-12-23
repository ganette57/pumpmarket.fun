# Vercel Production uniquement — Referral Release 1

Projet pumpmarket-fun, Root Directory app, Node24.x, Next15.5.29. Aucun Preview.
Aucun secret n'est créé/récupéré par cette procédure. Ne pas copier un fichier DEV dans Vercel.

## Valeurs publiques exactes

Ces variables restent serveur, même si leurs valeurs ne sont pas secrètes.

| Variable | Valeur Production |
| --- | --- |
| REFERRAL_PRODUCTION_ACK | mainnet-prod-configured-v1 |
| REFERRAL_ATTRIBUTION_UI_ENABLED | true |
| REFERRAL_ATTRIBUTION_LOCALHOST_ENABLED | false |
| REFERRAL_ATTRIBUTION_ORIGIN | https://funmarket.app |
| REFERRAL_ATTRIBUTION_ENVIRONMENT | production |
| REFERRAL_ATTRIBUTION_CLUSTER | mainnet-beta |
| REFERRAL_ADMIN_ENABLED | true |
| REFERRAL_ADMIN_DEV_ENABLED | false |
| REFERRAL_PG_PROJECT_REF | lrzxrciozsujfpxbazmq |
| REFERRAL_PG_PORT | 6543 |
| REFERRAL_PG_DATABASE | postgres |
| REFERRAL_PG_USER | referral_financial_login_a.lrzxrciozsujfpxbazmq |
| REFERRAL_SOLANA_GENESIS_MAINNET | 5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d |
| REFERRAL_ACTIVITY_ENABLED | true |
| REFERRAL_BACKGROUND_ENABLED | false |
| REFERRAL_PAYOUT_PREPARATION_ENABLED | false |
| REFERRAL_PAYOUT_EXECUTION_ENABLED | false |

Pour un seul déploiement prêt au calcul manuel après validation Mainnet et GO SQL :

| Variable | Valeur cible, sous GO de configuration |
| --- | --- |
| REFERRAL_INDEXER_MODE | ENABLED |
| REFERRAL_FINANCIAL_ENABLE_ACK | verified-attribution-v1 |
| REFERRAL_MANUAL_CALCULATION_ENABLED | true |

**Cela ne remplace jamais le GO d'activation SQL.** Le garde commissions_enabled reste false jusqu'à installation, sonde Mainnet et exécution approuvée de 05_enable_commissions_guarded.sql. Aucune requête n'est déclenchée au démarrage du serveur. Si le GO de configuration n'est pas donné : INDEXER_MODE=DISABLED, MANUAL_CALCULATION_ENABLED=false et ACK absent ; un nouveau déploiement sera requis pour les ouvrir.

## À renseigner privément, aucun secret dans le chat

| Variable | Source et format attendu |
| --- | --- |
| REFERRAL_PG_HOST | Hôte transaction pooler du projet PROD, panneau Connect Supabase ; domaine *.pooler.supabase.com, sans protocole ni port. Région non confirmée localement : ne pas inventer cet hôte. |
| REFERRAL_PG_PASSWORD | Mot de passe du seul LOGIN financier, attribué par l'opérateur avec psql interactif \\password ; ne jamais utiliser postgres/service_role/JWT comme fallback. |
| REFERRAL_PG_CA_CERT | Certificat CA officiel complet PEM, pas un chemin .crt ; vrais retours à la ligne ou \\n littéraux. Certificat valide et validation hostname/TLS obligatoires. |
| REFERRAL_SOLANA_RPC_MAINNET | URL HTTPS serveur Mainnet avec historique suffisant entre deux traitements hebdomadaires. URL avec clé API = secret ; fournisseur privé existant possible après vérification genesis/frais. |
| REFERRAL_SOLANA_RPC_FALLBACKS_MAINNET | Facultatif : tableau JSON de 0 à 2 URL HTTPS historiques, chacune du même Mainnet. Omettre si non configuré, pas de chaîne vide invalide ni URL DEV. |

Pas de nouveau secret de scheduler. Le mécanisme Ed25519 réutilise ADMIN_SESSION_SECRET côté serveur, sans clé privée wallet sur le serveur.

## Variables à laisser ABSENTES

REFERRAL_PAYOUT_TREASURY, REFERRAL_PAYOUT_ENABLE_ACK, REFERRAL_PAYOUT_CLUSTER, REFERRAL_PAYOUT_PROJECT_REF,
REFERRAL_ATTRIBUTION_VERIFIER_JWT, REFERRAL_RECONCILE_SECRET, REFERRAL_WEBHOOK_SECRET,
REFERRAL_DEVNET_COMMISSION_ENABLED, REFERRAL_DEVNET_MANUAL_ACK, toutes les RPC/genesis DEVNET financières et gates DEV.
Ne configurer aucun cron Referral. CRON_SECRET existant des deux résolutions est conservé, jamais affiché/rotaté ici.

## Dépendances existantes à préserver

- NEXT_PUBLIC_SUPABASE_URL et SUPABASE_URL : https://lrzxrciozsujfpxbazmq.supabase.co. Anon key et service key du **même** projet PROD, stockées privément. La service key existante est utilisée pour les seules opérations comptables serveur ; l'attribution utilise toujours le LOGIN dédié, sans fallback.
- NEXT_PUBLIC_SOLANA_CLUSTER : mainnet-beta ; NEXT_PUBLIC_PROGRAM_ID : DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ. Conserver le RPC public et le fonctionnement des wallets/trades existants.
- Configuration Admin déjà validée : ADMIN_PASSWORD, ADMIN_SESSION_SECRET, NEXT_PUBLIC_ADMIN_WALLET, ADMIN_ALLOWED_ORIGINS=https://funmarket.app, ADMIN_RATE_LIMIT_REDIS_REST_URL, ADMIN_RATE_LIMIT_REDIS_REST_TOKEN, ADMIN_SOLANA_CLUSTER=mainnet-beta, ADMIN_SOLANA_GENESIS_HASH=5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d, ADMIN_SOLANA_PROGRAM_ID=DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ et ADMIN_SOLANA_RPC_URL Mainnet privé.
- PLAY_SESSION_SECRET existant ; NEXT_PUBLIC_PRIVY_APP_ID et PRIVY_APP_SECRET du même projet Privy, éventuels client ID/verification key existants. Ne pas les régénérer ou changer l'authentification. Les contestations ne changent pas dans Release 1 ; aucune nouvelle variable CONTEST_ORIGIN nécessaire.
- Conserver toutes les variables Sports/Crypto/Live/workers/résolution actuelles, sans activation implicite.

Les noms sont vérifiés dans le code ; la présence/valeur réelle Vercel n'a pas été consultée pendant cette tâche. Contrôler dans le panneau Production, sans export ni capture de secrets. Les dix variables Admin déclarées présentes par l'opérateur ne sont pas redemandées.
