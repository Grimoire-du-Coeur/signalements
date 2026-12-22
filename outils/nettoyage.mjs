// Supprime les captures des tickets fermés depuis au moins sept jours, jamais celles d'un ticket ouvert.
// Aucune dépendance. L'API GitHub est seulement lue (GET) ; le commit est fait par le workflow.
// Usage : node outils/nettoyage.mjs [--supprimer] [--racine <dossier>]
// Sans --supprimer, c'est une simulation : rien n'est supprimé. Jeton lu dans GITHUB_TOKEN.

import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MOTIF = /^\d{4}\/(0[1-9]|1[0-2])\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;
export const DEPOTS = ["signalements", "P2-IS-FR-PSP", "P1-FR-PSP", "JackBros-FR-VB", "SMT-II-FR-PSX", "PQ2-FR-3DS"];
export const DELAI_JOURS = 7;

const ORG = "Grimoire-du-Coeur";
const API = "https://api.github.com/";
const PAGES_MAX = 500;
const ATTENTE_MS = 30000;
const JOUR_MS = 86400000;
// Même forme que MOTIF, mais sans ancres : retrouve un chemin au milieu d'un texte ou d'un lien.
const MOTIF_DANS_TEXTE = new RegExp(MOTIF.source.slice(1, -1), "gi");

// ---- Liste des images (d'après l'arbre extrait, jamais d'après le texte des tickets) ----

function sousDossiers(dossier, motif) {
  return readdirSync(dossier, { withFileTypes: true })
    .filter((e) => e.isDirectory() && motif.test(e.name))
    .map((e) => e.name);
}

export function listerImages(racine) {
  const images = [];
  for (const annee of sousDossiers(racine, /^\d{4}$/)) {
    for (const mois of sousDossiers(join(racine, annee), /^\d{2}$/)) {
      for (const entree of readdirSync(join(racine, annee, mois), { withFileTypes: true })) {
        const chemin = `${annee}/${mois}/${entree.name}`;
        if (entree.isFile() && MOTIF.test(chemin)) images.push(chemin);
      }
    }
  }
  return images.sort();
}

// ---- Lecture des tickets d'un dépôt ----

function pageSuivante(entete) {
  const trouve = /<([^>]*)>\s*;\s*rel="next"/.exec(entete || "");
  return trouve ? trouve[1] : null;
}

// Lit toutes les pages d'une liste. Au moindre doute, lève une erreur : jamais de liste partielle.
async function lirePages(premiere, { fetch, entetes, echec, compteur }) {
  const elements = [];
  let url = premiere;
  while (url !== null) {
    if (!url.startsWith(API)) throw echec("page suivante hors de l'API GitHub");
    if (compteur.pages >= PAGES_MAX) throw echec(`plus de ${PAGES_MAX} pages`);
    compteur.pages++;
    let reponse;
    try {
      reponse = await fetch(url, {
        method: "GET",
        headers: entetes,
        redirect: "error",
        signal: AbortSignal.timeout(ATTENTE_MS),
      });
    } catch (erreur) {
      // Le message d'origine n'est pas repris : il pourrait citer les en-têtes, donc le jeton.
      throw echec(erreur?.name === "TimeoutError" ? "délai dépassé" : "requête impossible");
    }
    if (reponse.status !== 200) throw echec(`réponse HTTP ${reponse.status}`);
    let lot;
    try {
      lot = await reponse.json();
    } catch {
      throw echec("réponse illisible (JSON attendu)");
    }
    if (!Array.isArray(lot)) throw echec("réponse inattendue (liste attendue)");
    for (const element of lot) {
      if (element === null || typeof element !== "object") throw echec("élément de liste invalide");
      elements.push(element);
    }
    url = pageSuivante(reponse.headers.get("link"));
  }
  return elements;
}

function texte(corps, echec) {
  if (corps === null || corps === undefined) return "";
  if (typeof corps !== "string") throw echec("corps de texte invalide");
  return corps;
}

export async function lireDepot(depot, { fetch = globalThis.fetch, jeton } = {}) {
  const echec = (raison) => new Error(`${depot} : ${raison}`);
  const entetes = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "nettoyage-captures",
  };
  if (jeton) entetes.Authorization = `Bearer ${jeton}`;
  const compteur = { pages: 0 };
  const options = { fetch, entetes, echec, compteur };
  const base = `${API}repos/${ORG}/${depot}/issues`;

  const elements = await lirePages(`${base}?state=all&per_page=100`, options);
  const commentaires = await lirePages(`${base}/comments?per_page=100`, options);

  const tickets = new Map();
  const demandes = new Set(); // numéros des pull requests
  for (const element of elements) {
    const numero = element.number;
    if (!Number.isInteger(numero)) throw echec("numéro de ticket invalide");
    if (element.pull_request !== undefined) {
      demandes.add(numero);
      continue;
    }
    if (element.state !== "open" && element.state !== "closed") throw echec(`état inconnu pour le ticket ${numero}`);
    let fermeLe = null;
    if (element.state === "closed") {
      fermeLe = typeof element.closed_at === "string" ? Date.parse(element.closed_at) : NaN;
      if (Number.isNaN(fermeLe)) throw echec(`date de fermeture illisible pour le ticket ${numero}`);
    }
    tickets.set(numero, { depot, numero, etat: element.state, fermeLe, textes: [texte(element.body, echec)] });
  }

  const ouverts = [...tickets.values()].filter((t) => t.etat === "open").length;
  const fermes = tickets.size - ouverts;
  const nombreTickets = tickets.size;

  for (const commentaire of commentaires) {
    const trouve = typeof commentaire.issue_url === "string" && /\/issues\/(\d+)$/.exec(commentaire.issue_url);
    if (!trouve) throw echec("commentaire sans ticket identifiable");
    const numero = Number(trouve[1]);
    if (demandes.has(numero)) continue;
    // Numéro absent des deux listes : compté comme un ticket ouvert, pour bloquer la suppression.
    if (!tickets.has(numero)) tickets.set(numero, { depot, numero, etat: "open", fermeLe: null, textes: [] });
    tickets.get(numero).textes.push(texte(commentaire.body, echec));
  }

  return {
    depot,
    tickets: [...tickets.values()],
    nombreTickets,
    ouverts,
    fermes,
    pullRequests: demandes.size,
    commentaires: commentaires.length,
    pages: compteur.pages,
  };
}

// ---- Décision ----

export function decider(images, tickets, maintenant) {
  const references = new Map(images.map((image) => [image, new Set()]));
  for (const ticket of tickets) {
    for (const contenu of ticket.textes) {
      for (const [chemin] of contenu.matchAll(MOTIF_DANS_TEXTE)) references.get(chemin.toLowerCase())?.add(ticket);
    }
  }

  const aSupprimer = [];
  let gardeesOuvert = 0;
  let gardeesDelai = 0;
  let orphelines = 0;
  for (const image of images) {
    const refs = [...references.get(image)];
    if (refs.length === 0) {
      orphelines++;
      continue;
    }
    const ouverts = refs.filter((t) => t.etat !== "closed");
    const fermes = refs.filter((t) => t.etat === "closed");
    if (ouverts.length > 0) { gardeesOuvert++; continue; } // garde : aucun ticket ouvert
    const dernier = fermes.reduce((max, t) => Math.max(max, t.fermeLe), -Infinity);
    if (fermes.length === 0 || !(maintenant - dernier >= DELAI_JOURS * JOUR_MS)) {
      gardeesDelai++;
      continue;
    }
    aSupprimer.push(image);
  }
  return { aSupprimer, gardeesOuvert, gardeesDelai, orphelines };
}

// ---- Enchaînement ----

export async function nettoyer({
  racine,
  fetch = globalThis.fetch,
  jeton,
  maintenant = Date.now(),
  supprimer = false,
  journal = console.log,
}) {
  const images = listerImages(racine);

  // Les six dépôts sont lus en entier avant toute décision : une seule erreur arrête tout.
  const lectures = [];
  for (const depot of DEPOTS) lectures.push(await lireDepot(depot, { fetch, jeton }));

  const tickets = lectures.flatMap((lecture) => lecture.tickets);
  const { aSupprimer, gardeesOuvert, gardeesDelai, orphelines } = decider(images, tickets, maintenant);
  const parDepot = lectures.map(({ tickets: _, ...comptes }) => comptes);

  for (const c of parDepot) {
    journal(
      `${c.depot} : ${c.nombreTickets} tickets (${c.ouverts} ouverts, ${c.fermes} fermés), ` +
        `${c.pullRequests} pull requests ignorées, ${c.commentaires} commentaires, ${c.pages} pages`,
    );
  }
  journal(`Images : ${images.length}`);
  journal(`Gardées (ticket ouvert) : ${gardeesOuvert}`);
  journal(`Gardées (délai de ${DELAI_JOURS} jours) : ${gardeesDelai}`);
  journal(`Sans ticket (gardées) : ${orphelines}`);
  if (aSupprimer.length > 0) {
    journal("À supprimer :");
    for (const chemin of aSupprimer) journal(chemin);
  } else {
    journal("Rien à supprimer.");
  }

  const supprimees = [];
  if (supprimer === true) {
    for (const chemin of aSupprimer) {
      const complet = join(racine, ...chemin.split("/"));
      if (!MOTIF.test(chemin) || !lstatSync(complet).isFile()) {
        throw new Error(`suppression refusée : ${chemin}`);
      }
      unlinkSync(complet);
      supprimees.push(chemin);
    }
    journal(`Supprimées : ${supprimees.length}`);
  } else {
    journal("Simulation : rien n'est supprimé.");
  }

  return { supprimees, aSupprimer, gardeesOuvert, gardeesDelai, orphelines, parDepot };
}

// ---- Ligne de commande ----

function lireArguments(args) {
  let supprimer = false;
  let racine = fileURLToPath(new URL("..", import.meta.url));
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--supprimer") {
      supprimer = true;
    } else if (args[i] === "--racine") {
      const valeur = args[++i];
      if (!valeur || valeur.startsWith("--")) throw new Error("--racine attend un dossier");
      racine = resolve(valeur);
    } else {
      throw new Error(`argument inconnu : ${args[i]}`);
    }
  }
  return { supprimer, racine };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await nettoyer({ ...lireArguments(process.argv.slice(2)), jeton: process.env.GITHUB_TOKEN });
  } catch (erreur) {
    console.error(`ERREUR : ${erreur.message}`);
    process.exitCode = 1;
  }
}
