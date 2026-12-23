# Résultats ciblés — Referral Release 1

- PASS : installation des dépendances du lockfile en mode offline (1634 paquets), Node24 et build complet Next15.5.29, TypeScript inclus. Le premier build a été bloqué uniquement par l'accès Google Fonts ; le second a utilisé le harnais autorisant seulement ces polices, refusant RPC/Supabase/autres services métier. Aucune police ni design changé. Warnings connus Browserslist, lockfiles, imports Privy/viem.
- PASS : 19 entrées ciblées, zéro échec : calcul manuel, autorisation/signature Admin, dashboard, calcul/indexer/attribution, PostgreSQL, sécurité Admin et preuve de périmètre. Ce nombre n'est pas un nombre de scénarios de navigateur ou de transactions réelles.
- PASS : 34 sources Create/Trade/Live/Feed/contest/PLAY/programmes/Flash byte-identiques à bd9c0e0 ; deux crons de résolution inchangés.
- PASS SQL local jetable PGlite : le bundle échoue avec le droit PUBLIC, rollback atomique complet ; après retrait PUBLIC seul, même bundle inchangé PASS, huit invokers et NOLOGIN PASS, postflight financier fermé PASS. Aucune passerelle de contestation créée. Les ACL/policies markets restent identiques au diagnostic (RLS off et deux policies permissives) et les permissions explicites de tous les anciens appelants restent identiques. Ce test prouve la séparation ; il ne valide pas les permissions historiques comme sûres.
- PASS : rollback pré-financier exact (grantees/grantors/options), refus du rollback PUBLIC après création des rôles financiers.

Le calcul, la preuve on-chain et les composants financiers sont repris de la candidate manuelle ; aucun nouveau développement de moteur. Aucun nouveau test DEVNET : le test financier antérieur de frais 7 962 630 / commission 2 388 789 lamports reste acquis.

NON TESTÉ dans cette tâche : configuration Vercel réelle, connexion LOGIN PROD, observation Mainnet indépendante, comportement navigateur post-déploiement. Ces étapes restent opérateur sous GO. Aucun compte réel, base hébergée, clé privée ou variable privée consulté ; aucune activation/transaction/paiement/commit/push/Preview/déploiement.

Risques différés explicitement : écritures publiques markets, quatre RPC toujours accessibles aux rôles historiques et route de proposition historique. Ils ne sont pas corrigés par Release 1. Release 2 doit les traiter, en partant du commit de référence Release 1.
