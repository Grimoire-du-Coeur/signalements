# signalements
Captures jointes aux signalements de bugs envoyés depuis personalegrimoireducoeur.fr/signaler/

## Nettoyage automatique des captures

Une image est supprimée seulement si au moins un ticket fermé l'affiche et qu'aucun ticket ouvert ne l'affiche. On attend 7 jours après la dernière fermeture, pour laisser le temps de rouvrir.

Les tickets (description et commentaires) de six dépôts sont lus : signalements, P2-IS-FR-PSP, P1-FR-PSP, JackBros-FR-VB, SMT-II-FR-PSX et PQ2-FR-3DS.

- Les images qu'aucun ticket n'affiche sont gardées et seulement comptées.
- À la moindre erreur de lecture, tout s'arrête et rien n'est supprimé.

### Lancement

Le nettoyage tourne chaque jour. On peut aussi le lancer à la main depuis l'onglet Actions : la case « simulation » est cochée par défaut et rien n'est alors supprimé. Un lancement manuel depuis une autre branche que `main` est toujours une simulation.

Si une capture arrive pendant le nettoyage, l'envoi des suppressions est refusé. Le lancement échoue sans rien perdre et celui du lendemain réessaie.

GitHub désactive les tâches planifiées d'un dépôt public après 60 jours sans activité. On peut les réactiver depuis l'onglet Actions.

### En local

- Simulation : `node outils/nettoyage.mjs`
- Test : `node outils/test_nettoyage.mjs`

### À savoir

- Une image supprimée reste dans l'historique git, où on peut encore l'atteindre avec le SHA de son commit. Ce n'est pas un effacement : pour un contenu sensible, demandez à un mainteneur.
- Si un dépôt de jeu est ajouté au formulaire (table `JEUX` du Worker), il faut aussi l'ajouter à `DEPOTS` dans `outils/nettoyage.mjs`.
