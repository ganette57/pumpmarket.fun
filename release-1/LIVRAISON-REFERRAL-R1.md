# Release 1 — Referral indépendant

Candidate : `/Users/gaetleo/funmarket-releases/Referral-R1-20261211`.
Base : `bd9c0e05d5e8263d379d7ebdac75531d8fe0f7ce`, dernier SHA Production fourni par l'opérateur. Un main distant différent arrête la préparation ; aucun écrasement/force.
La R6 précédente et le worktree principal restent intacts. Aucun commit ni écriture hébergée effectué.

## Périmètre exact

Attribution vérifiée, dashboards utilisateur/Admin, calcul manuel hebdomadaire par signature Admin externe et session existante, lots courts/cursor persistant/reprise/idempotence, historique et montants dus, LOGIN dédié/TLS, Admin sécurisé et Next15.5.29. Le moteur financier est identique à la candidate manuelle validée.

Aucune modification de Create, Trade, Feed, Live, markets.ts, PLAY, programmes Solana, contestations ou synchronisation volumes/supplies. Les deux crons de résolution restent à 02:00 et 03:00 UTC ; aucun cron Referral, Preview, worker ou ordonnanceur externe.

La passerelle 10 et les scripts de bascule 11/12/19 de R6 ne font pas partie de cette livraison. Ne pas les lancer. Les formulaires et appels legacy restent ceux de la production de référence.

## Seule dépendance legacy nécessaire

Phase C refuse tout accès du vérificateur aux SECURITY DEFINER hors attribution. Le LOGIN refuse également les routines hors allowlist. PUBLIC s'applique à tous les rôles PostgreSQL, même NOINHERIT ; un REVOKE sur le seul vérificateur ne peut pas annuler un droit PUBLIC.

`00_referral_role_isolation.sql` retire uniquement EXECUTE FROM PUBLIC sur les quatre signatures/hash PROD examinées. Il conserve exactement les droits explicites **postgres, anon, authenticated, service_role**, sans en ajouter. Les fonctions ne changent pas. Les huit invokers restent dans l'allowlist exacte du LOGIN. Ni table, ni policy, ni RLS, ni lecture/écriture markets ne change.

Cette restriction satisfait les gardes financiers sans les modifier. Elle ne corrige PAS les accès anonymes legacy, markets RLS désactivée ni la route propose historique : ces problèmes restent connus pour Release 2. Le Referral ne doit jamais prendre ces données métier éditables comme preuve de frais ou propriété ; le moteur existant vérifie les transactions Mainnet et comptes on-chain. Le périmètre Release 1 n'est donc pas une certification de sécurité globale du site.

## Ordre SQL PROD après GO

Projet SQL Editor : **lrzxrciozsujfpxbazmq**, session postgres. Backup/PITR disponible. Fichiers entiers, une transaction par fichier ; erreur = STOP et ROLLBACK si nécessaire. Aucun script DEV, aucune importation de données DEV.

1. `release-1/00_referral_role_isolation.sql` : renseigner uniquement `approved_action text:='ISOLATE_REFERRAL_KEEP_EXISTING_CALLERS'`. Hashes, owner, cinq grantees uniques et grantors/options vérifiés avant retrait PUBLIC ; matrice effective vérifiée après.
2. `release-1/00_referral_role_postflight.sql` : attendu PASS_REFERRAL_ISOLATED_EXISTING_CALLERS_PRESERVED. Les quatre fonctions restent exécutables par anon/authenticated/service_role ; elles ne le seront pas par les nouveaux rôles financiers.
3. `app/supabase/production/01_referral_mainnet_install.sql` : `approved_project text := 'lrzxrciozsujfpxbazmq'`. Bundle financier fermé incluant A/B/C et dépendances reporting/lots/external signing. Ne pas rejouer séparément les sources déjà incluses. Les tables de paiement servent au reporting et à la préparation ; tous les gates d'exécution restent fermés.
4. `app/supabase/migrations/20261107_referral_activity_details.sql`.
5. `app/supabase/migrations/20261108_referral_commission_presentation.sql`.
6. `app/supabase/migrations/20261127_referral_program_discovery.sql` (version calcul manuel de cette candidate, aucune version automatique).
7. `release-r6/sql/02_R6_postflight_read_only.sql`.
8. `release-1/16_prod_financial_login_reviewed.sql` : eight exact invokers, zéro accès direct aux tables/séquences, resolver interdit, NOLOGIN sans password. Aucune commande administrateur ni fallback.
9. Opérateur seulement, session privée psql : `\password referral_financial_login_a`, puis `ALTER ROLE referral_financial_login_a LOGIN;`. Aucun password dans SQL Editor/chat/argv/dépôt. Stockage privé puis Vercel Production uniquement.
10. `release-1/17_financial_postflight_read_only.sql` : PASS_RELEASE1_CLOSED_AND_ISOLATED. Aucune référence à la passerelle ; commissions/paiements false, trésorerie NULL, découverte vide.
11. Sous GO connecté, après configuration privée :

```sh
cd /Users/gaetleo/funmarket-releases/Referral-R1-20261211/app
node --env-file=/Users/gaetleo/.config/funmarket/referral-prod.env scripts/referral-financial-prod-probe.cjs
```

Neuf contrôles PASS, READ ONLY/rejet volontaire/ROLLBACK/restauration du rôle ; aucune attribution réelle.

## Vercel et livraison Git

Voir VARIABLES-PRODUCTION.md pour les seuls paramètres Referral et les dépendances existantes à préserver. Scope Production uniquement, aucun Preview. Aucun secret créé, récupéré, affiché ni exporté par l'agent. Les variables réellement manquantes doivent être vérifiées dans le panneau par l'opérateur : ce dossier ne prétend pas avoir lu Vercel.

La cible runtime prépare le calcul manuel (ENABLED + ACK + MANUAL_CALCULATION_ENABLED=true) mais ne crée aucune commission tant que commissions_enabled reste false en SQL. Cette configuration requiert le GO de livraison ; le GO d'activation SQL reste distinct.

Préparation Git isolée, sans commit ni push :

```sh
cd /Users/gaetleo/funmarket-releases/Referral-R1-20261211
sh release-1/prepare-integration.sh
```

Après GO commit/push et étapes SQL/configuration ci-dessus :

```sh
(
 set -eu
 cd /Users/gaetleo/funmarket-releases/referral-r1-production-checkout
 test "$(git branch --show-current)" = codex/referral-r1-20261211
 test "$(git rev-parse HEAD)" = bd9c0e05d5e8263d379d7ebdac75531d8fe0f7ce
 test "$(git ls-remote origin refs/heads/main | cut -f1)" = bd9c0e05d5e8263d379d7ebdac75531d8fe0f7ce
 git diff --quiet
 git diff --cached --check
 git diff --cached --no-renames --binary --full-index --no-ext-diff --no-textconv > .git/approved-r1.patch
 cmp .git/approved-r1.patch /Users/gaetleo/funmarket-releases/Referral-R1-20261211/release-1/referral-r1.patch
 git commit -m "feat: release isolated Referral with manual Mainnet accounting"
 git tag -a funmarket-referral-r1-20261211 -m "Reference release before Markets security work"
 git rev-parse HEAD
 git push origin HEAD:refs/heads/main
)
```

Le commit et le tag sont seulement préparés, PAS créés. Le tag local identifie la référence pour Release 2 ; conserver le SHA du commit et du déploiement Ready. Ne pas pousser une branche Preview. Si la protection de main impose une PR, STOP et convenir d'un chemin Production autorisé ; pas de contournement ni force. Ne pas exécuter un déploiement CLI parallèle au push main.

## Contrôles après déploiement et activation séparée

1. Vercel Ready, SHA attendu, Root Directory app, Node24/Next15.5.29, domaine funmarket.app et deux crons de résolution seulement.
2. Connexion Google/Privy et wallet externe ; Home/Live/Trade/Create accessibles sans transaction ; Admin refuse mauvais password, Referral exige la signature externe. Les parcours legacy restent inchangés.
3. Lien /r, attribution réelle entre utilisateurs distincts, dashboard isolé par identité. Avant GO SQL, bouton de calcul bloqué et aucune commission.
4. Sous GO lecture, sonde existante sur une transaction Mainnet existante :

```sh
node --env-file=/Users/gaetleo/.config/funmarket/referral-prod.env scripts/referral-mainnet-read-only.cjs <SIGNATURE_MAINNET_EXISTANTE>
```

DRY_RUN forcé sans écritures. Vérifier genesis/programme/finalisation/frais ; une absence d'attribution passée n'est pas une commission due. Un RPC historique doit conserver l'intervalle hebdomadaire entier ; ancre purgée = arrêt, jamais déplacement de frontière ou montant inventé.
5. Après GO commissions séparé, même sonde `--observe`, puis `05_enable_commissions_guarded.sql` (observation fraîche <60 s, projet et ACK), et `06_commissions_postflight_read_only.sql`. Ne pas activer avant installation et preuve Mainnet. Aucun nouveau test DEVNET requis.
6. Après de futurs trades éligibles : Admin → Calculer les commissions. Une signature autorise au plus cinq minutes, interface en lots courts pendant quatre minutes, puis reprise par nouveau clic. Cursor persistant, montants dus exacts, erreurs expurgées ; aucun utilisateur connecté nécessaire. Vérifier un rejeu sans double crédit. Aucun BUY ni transfert par l'agent.
7. Paiements false dans SQL/runtime, trésorerie absente, export/broadcast bloqués.

## Retour arrière

Stopper les lots puis `04_freeze_financial.sql` sous GO ; conserver preuves, attributions, curseurs, commissions et réservations. Ne jamais reset la frontière d'activation ni supprimer de ledger. Revenir uniquement à une version applicative compatible avec les mêmes tables, flags fermés.

`00_referral_role_rollback.sql` restaure exactement PUBLIC et les ACL initiales UNIQUEMENT avant la création des rôles financiers et après GO spécifique. Une fois les rôles financiers présents, il refuse de réexposer les RPC ; conserver cette restriction lors d'un rollback applicatif. Ne pas supprimer les rôles pour forcer le rollback après création d'historique.

Release 2 partira du commit/tag Release 1, avec son propre correctif Markets et tests Create/BUY/SELL/Live/Feed. Aucune révocation Markets ni bascule de contestation ne fait partie de Release 1.
