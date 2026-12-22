// Test hors ligne de outils/nettoyage.mjs : fausses réponses d'API, arbres jetables, aucun réseau.
// Usage : node outils/test_nettoyage.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { listerImages, nettoyer } from "./nettoyage.mjs";

// Valeurs attendues écrites en dur : les reprendre du script ne prouverait rien.
const DEPOTS_ATTENDUS = ["signalements", "P2-IS-FR-PSP", "P1-FR-PSP", "JackBros-FR-VB", "SMT-II-FR-PSX", "PQ2-FR-3DS"];
const BASE = "https://api.github.com/repos/Grimoire-du-Coeur/";
const urlTickets = (depot) => `${BASE}${depot}/issues?state=all&per_page=100`;
const urlCommentaires = (depot) => `${BASE}${depot}/issues/comments?per_page=100`;
const PAGE2 = "https://api.github.com/repositories/1/issues?state=all&per_page=100&after=abc&page=2";

const MAINTENANT = Date.UTC(2026, 11, 22, 10);
const JOUR = 86400000;
const JETON = "faux-jeton-de-test-0123456789";

// Filet de sécurité : le vrai réseau ne doit jamais être atteint.
const fuites = [];
globalThis.fetch = async (url) => {
  fuites.push(String(url));
  throw new Error("réseau interdit dans le test");
};

// ---- Images et liens ----

const image = (n, ext = "png") => `2026/12/${String(n).padStart(8, "0")}-abcd-ef01-2345-6789abcdef01.${ext}`;
const A = image(1);
const B = image(2, "jpg");
const lien = (chemin) => `![capture](https://raw.githubusercontent.com/Grimoire-du-Coeur/signalements/main/${chemin})`;
const lienBlob = (chemin) => `https://github.com/Grimoire-du-Coeur/signalements/blob/main/${chemin}?raw=true`;

// ---- Tickets et réponses fictives ----

const iso = (ms) => new Date(ms).toISOString();
const ouvert = (numero, body = "") => ({ number: numero, state: "open", closed_at: null, body });
const ferme = (numero, jours, body = "", ajout = 0) => ({
  number: numero,
  state: "closed",
  closed_at: iso(MAINTENANT - jours * JOUR + ajout),
  body,
});
const commentaire = (numero, body) => ({ issue_url: `${BASE}signalements/issues/${numero}`, body });

// Table URL -> { status, json | texte, link, jette }. Les six dépôts répondent [] par défaut.
function table(remplacements = {}) {
  const t = {};
  for (const depot of DEPOTS_ATTENDUS) {
    t[urlTickets(depot)] = { json: [] };
    t[urlCommentaires(depot)] = { json: [] };
  }
  return { ...t, ...remplacements };
}

const tickets = (depot, ...liste) => ({ [urlTickets(depot)]: { json: liste } });
const commentaires = (depot, ...liste) => ({ [urlCommentaires(depot)]: { json: liste } });

// Deux pages de tickets pour un dépôt, avec de vrais en-têtes Link à curseur.
function deuxPages(depot, page1, page2) {
  const premiere = urlTickets(depot);
  return {
    [premiere]: { json: page1, link: `<${PAGE2}>; rel="next", <${PAGE2}>; rel="last"` },
    [PAGE2]: { json: page2, link: `<${premiere}>; rel="prev", <${premiere}>; rel="first"` },
  };
}

function fauxFetch(reponses, appels, violations) {
  return async (url, options = {}) => {
    const methode = options.method ?? "GET";
    appels.push({ url: String(url), methode, entetes: options.headers ?? {} });
    // nettoyer remplace toute exception par « requête impossible » : on note les écarts à part.
    if (methode !== "GET") {
      violations.push(`méthode ${methode} sur ${url}`);
      throw new Error("méthode interdite");
    }
    if (!Object.hasOwn(reponses, url)) {
      violations.push(`URL inconnue ${url}`);
      throw new Error("URL inconnue");
    }
    const r = reponses[url];
    if (r.jette) throw new TypeError("fetch failed");
    const headers = { "content-type": "application/json" };
    if (r.link) headers.link = r.link;
    return new Response(r.texte ?? JSON.stringify(r.json), { status: r.status ?? 200, headers });
  };
}

// ---- Arbre jetable ----

function fichiers(racine) {
  return readdirSync(racine, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => relative(racine, join(e.parentPath ?? e.path, e.name)).replaceAll("\\", "/"))
    .sort();
}

async function avecArbre(chemins, action) {
  const racine = mkdtempSync(join(tmpdir(), "test-nettoyage-"));
  try {
    for (const chemin of chemins) {
      const complet = join(racine, ...chemin.split("/"));
      mkdirSync(dirname(complet), { recursive: true });
      writeFileSync(complet, "x");
    }
    return await action(racine);
  } finally {
    rmSync(racine, { recursive: true, force: true });
  }
}

async function lancer(racine, reponses, { jeton, supprimer = true } = {}) {
  const appels = [];
  const violations = [];
  const lignes = [];
  let resultat;
  let erreur;
  try {
    resultat = await nettoyer({
      racine,
      fetch: fauxFetch(reponses, appels, violations),
      jeton,
      maintenant: MAINTENANT,
      supprimer,
      journal: (ligne) => lignes.push(ligne),
    });
  } catch (e) {
    erreur = e;
  }
  assert.deepEqual(violations, [], "appels hors de la table");
  return { resultat, erreur, appels, lignes };
}

// Lance nettoyer sur un arbre et vérifie les fichiers restants ainsi que tous les compteurs.
async function verifier({ images, reponses, supprimees = [], ouverts = 0, delai = 0, orphelines = 0 }) {
  await avecArbre(images, async (racine) => {
    const { resultat, erreur } = await lancer(racine, reponses);
    assert.ifError(erreur);
    assert.deepEqual(fichiers(racine), images.filter((i) => !supprimees.includes(i)).sort(), "fichiers restants");
    assert.deepEqual(resultat.supprimees, [...supprimees].sort(), "supprimees");
    assert.deepEqual(resultat.aSupprimer, [...supprimees].sort(), "aSupprimer");
    assert.equal(resultat.gardeesOuvert, ouverts, "gardeesOuvert");
    assert.equal(resultat.gardeesDelai, delai, "gardeesDelai");
    assert.equal(resultat.orphelines, orphelines, "orphelines");
  });
}

// ---- Cas ----

const cas = [];
const ajouter = (nom, action) => cas.push({ nom, action });

ajouter("1. ticket ouvert : image gardée", () =>
  verifier({ images: [A], reponses: table(tickets("signalements", ouvert(1, lien(A)))), ouverts: 1 }));

ajouter("2. fermé depuis 8 jours : image supprimée", () =>
  verifier({ images: [A], reponses: table(tickets("signalements", ferme(1, 8, lien(A)))), supprimees: [A] }));

ajouter("3. fermé depuis 2 jours : image gardée", () =>
  verifier({ images: [A], reponses: table(tickets("signalements", ferme(1, 2, lien(A)))), delai: 1 }));

ajouter("4. partagée entre un ouvert et un fermé de deux dépôts : gardée", () =>
  verifier({
    images: [A],
    reponses: table({
      ...tickets("P1-FR-PSP", ouvert(1, lien(A))),
      ...tickets("SMT-II-FR-PSX", ferme(1, 8, lien(A))),
    }),
    ouverts: 1,
  }));

ajouter("5. image orpheline : gardée et comptée", () =>
  verifier({ images: [A], reponses: table(), orphelines: 1 }));

ajouter("6a. lien sur la deuxième page de tickets : supprimée", () =>
  verifier({
    images: [A],
    reponses: table(deuxPages("signalements", [ouvert(1)], [ferme(2, 8, lien(A))])),
    supprimees: [A],
  }));

ajouter("6b. ticket ouvert en page 2 protège l'image d'un fermé en page 1", () =>
  verifier({
    images: [A],
    reponses: table(deuxPages("signalements", [ferme(1, 8, lien(A))], [ouvert(2, lien(A))])),
    ouverts: 1,
  }));

ajouter("7a. lien seulement dans un commentaire d'un fermé : supprimée", () =>
  verifier({
    images: [A],
    reponses: table({
      ...tickets("signalements", ferme(1, 8)),
      ...commentaires("signalements", commentaire(1, lien(A))),
    }),
    supprimees: [A],
  }));

ajouter("7b. lien dans un commentaire d'un ouvert : gardée", () =>
  verifier({
    images: [A],
    reponses: table({
      ...tickets("signalements", ouvert(1), ferme(2, 8, lien(A))),
      ...commentaires("signalements", commentaire(1, lien(A))),
    }),
    ouverts: 1,
  }));

// Cas 8 : une image est éligible (ticket de signalements fermé depuis 8 jours), puis la lecture échoue.
const eligible = tickets("signalements", ferme(1, 8, lien(A)));
const ETRANGER = "https://exemple.invalid/repositories/1/issues?page=2";
const derniere = urlTickets("PQ2-FR-3DS");

const pannes = [
  ["8a. erreur 500 sur le dernier dépôt", { [derniere]: { status: 500, json: { message: "erreur" } } }, /PQ2-FR-3DS : réponse HTTP 500/],
  [
    "8b. erreur sur la page 2 des tickets",
    { ...deuxPages("PQ2-FR-3DS", [], []), [PAGE2]: { status: 502, json: [] } },
    /PQ2-FR-3DS : réponse HTTP 502/,
  ],
  [
    "8c. erreur sur les commentaires",
    { [urlCommentaires("PQ2-FR-3DS")]: { status: 500, json: [] } },
    /PQ2-FR-3DS : réponse HTTP 500/,
  ],
  ["8d. réponse 200 avec un objet", { [derniere]: { json: { message: "objet" } } }, /PQ2-FR-3DS : réponse inattendue/],
  ["8e. JSON invalide", { [derniere]: { texte: "[{" } }, /PQ2-FR-3DS : réponse illisible/],
  ["8f. fetch qui lève", { [derniere]: { jette: true } }, /PQ2-FR-3DS : requête impossible/],
  [
    "8g. page suivante vers un autre hôte",
    { [derniere]: { json: [], link: `<${ETRANGER}>; rel="next"` } },
    /PQ2-FR-3DS : page suivante hors de l'API GitHub/,
  ],
  [
    "8h. ticket fermé sans closed_at",
    { [derniere]: { json: [{ number: 9, state: "closed", body: "" }] } },
    /PQ2-FR-3DS : date de fermeture illisible/,
  ],
];

for (const [nom, panne, message] of pannes) {
  ajouter(nom, () =>
    avecArbre([A, B], async (racine) => {
      const reponses = table({ ...eligible, ...panne });
      const { erreur, appels } = await lancer(racine, reponses);
      assert.ok(erreur, "nettoyer aurait dû rejeter");
      assert.match(erreur.message, message);
      assert.deepEqual(fichiers(racine), [A, B], "aucune suppression");
      assert.ok(!appels.some((a) => a.url === ETRANGER), "l'autre hôte ne doit pas être appelé");
    }));
}

ajouter("8z. témoin : sans la panne, la même image est supprimée", () =>
  verifier({ images: [A, B], reponses: table(eligible), supprimees: [A], orphelines: 1 }));

ajouter("9. falsificateur : rien hors du motif ne peut être supprimé", () => {
  const uuid = "00000001-1111-2222-3333-444444444444";
  const hors = [
    "README.md",
    "2026/12/logo.png",
    `2026/13/${uuid}.png`,
    `2026/12/${uuid}.gif`,
    `autre/2026/12/${uuid}.png`,
    "outils/x.mjs",
  ];
  // Le lien « autre/… » contient un chemin valide en sous-chaîne, absent de l'arbre.
  const corps = [...hors, "../README.md"].map(lien).join("\n");
  return avecArbre(hors, async (racine) => {
    assert.deepEqual(listerImages(racine), []);
    const { resultat, erreur } = await lancer(racine, table(tickets("signalements", ferme(1, 8, corps))));
    assert.ifError(erreur);
    assert.deepEqual(resultat.aSupprimer, []);
    assert.deepEqual(resultat.supprimees, []);
    assert.deepEqual(fichiers(racine), [...hors].sort(), "fichiers restants");
  });
});

ajouter("10. pull request ignorée, ainsi que son commentaire", () =>
  verifier({
    images: [A, B],
    reponses: table({
      ...tickets("signalements", { ...ferme(1, 8, lien(A)), pull_request: { url: "x" } }),
      ...commentaires("signalements", commentaire(1, lien(B))),
    }),
    orphelines: 2,
  }));

ajouter("11. commentaire d'un numéro inconnu : compté comme ouvert", () =>
  verifier({
    images: [A],
    reponses: table({
      ...tickets("signalements", ferme(1, 8, lien(A))),
      ...commentaires("signalements", commentaire(99, lien(A))),
    }),
    ouverts: 1,
  }));

ajouter("12a. fermé depuis exactement 7 jours : supprimée", () =>
  verifier({ images: [A], reponses: table(tickets("signalements", ferme(1, 7, lien(A)))), supprimees: [A] }));

ajouter("12b. 7 jours moins 1 seconde : gardée", () =>
  verifier({ images: [A], reponses: table(tickets("signalements", ferme(1, 7, lien(A), 1000))), delai: 1 }));

ajouter("12c. fermés depuis 30 jours et 2 jours : gardée", () =>
  verifier({
    images: [A],
    reponses: table(tickets("signalements", ferme(1, 30, lien(A)), ferme(2, 2, lien(A)))),
    delai: 1,
  }));

ajouter("13. simulation : liste sans supprimer", () =>
  avecArbre([A], async (racine) => {
    const { resultat, erreur } = await lancer(racine, table(eligible), { supprimer: false });
    assert.ifError(erreur);
    assert.deepEqual(resultat.aSupprimer, [A]);
    assert.deepEqual(resultat.supprimees, []);
    assert.deepEqual(fichiers(racine), [A]);
  }));

ajouter("14a. corps null, URL en majuscules et forme blob/main reconnues", () =>
  verifier({
    images: [A, B],
    reponses: table(
      tickets("signalements", ferme(1, 8, null), ferme(2, 8, lien(A).toUpperCase()), ferme(3, 8, lienBlob(B))),
    ),
    supprimees: [A, B],
  }));

ajouter("14b. un ticket ouvert protège aussi avec ces formes", () =>
  verifier({
    images: [A, B],
    reponses: table(
      tickets(
        "signalements",
        ferme(1, 8, `${lien(A)} ${lien(B)}`),
        ouvert(2, lien(A).toUpperCase()),
        ouvert(3, lienBlob(B)),
        ouvert(4, null),
      ),
    ),
    ouverts: 2,
  }));

ajouter("15a. le jeton est dans chaque appel et dans aucune ligne du journal", () =>
  avecArbre([A], async (racine) => {
    const { erreur, appels, lignes } = await lancer(racine, table(eligible), { jeton: JETON });
    assert.ifError(erreur);
    assert.equal(appels.length, 12);
    for (const a of appels) assert.equal(a.entetes.Authorization, `Bearer ${JETON}`, a.url);
    assert.ok(lignes.length > 0);
    for (const ligne of lignes) assert.ok(!ligne.includes(JETON), "jeton dans le journal");
    assert.deepEqual(fichiers(racine), []);
  }));

ajouter("15b. sans jeton, pas d'en-tête Authorization", () =>
  avecArbre([A], async (racine) => {
    const { erreur, appels } = await lancer(racine, table(eligible));
    assert.ifError(erreur);
    assert.equal(appels.length, 12);
    for (const a of appels) {
      assert.ok(!Object.keys(a.entetes).some((c) => c.toLowerCase() === "authorization"), a.url);
    }
    assert.deepEqual(fichiers(racine), []);
  }));

ajouter("16. les six dépôts sont lus, même sans image", () =>
  avecArbre([], async (racine) => {
    const { erreur, appels } = await lancer(racine, table());
    assert.ifError(erreur);
    assert.deepEqual(
      appels.map((a) => a.url).sort(),
      DEPOTS_ATTENDUS.flatMap((d) => [urlTickets(d), urlCommentaires(d)]).sort(),
    );
    assert.deepEqual(fichiers(racine), []);
  }));

ajouter("CLI : argument inconnu refusé avant tout appel réseau", () =>
  avecArbre([A, "bouchon.mjs"], async (racine) => {
    // Le bouchon remplace fetch dans le processus fils et laisse une trace s'il est appelé.
    const bouchon = join(racine, "bouchon.mjs");
    writeFileSync(
      bouchon,
      'globalThis.fetch = async () => { console.error("APPEL-RESEAU"); process.exit(42); };\n',
    );
    const script = fileURLToPath(new URL("./nettoyage.mjs", import.meta.url));
    assert.ok(existsSync(script));
    const fils = spawnSync(
      process.execPath,
      ["--import", pathToFileURL(bouchon).href, script, "--racine", racine, "--supprimer", "--inconnu"],
      { encoding: "utf8", timeout: 30000, env: { ...process.env, GITHUB_TOKEN: "" } },
    );
    assert.equal(fils.status, 1, fils.stderr);
    assert.match(fils.stderr, /argument inconnu : --inconnu/);
    assert.ok(!fils.stderr.includes("APPEL-RESEAU"), "appel réseau avant le refus");
    assert.deepEqual(fichiers(racine), [A, "bouchon.mjs"].sort());
  }));

// ---- Exécution ----

let reussis = 0;
let echecs = 0;
for (const { nom, action } of cas) {
  try {
    await action();
    assert.deepEqual(fuites, [], "appel au vrai réseau");
    reussis++;
    console.log(`ok     ${nom}`);
  } catch (erreur) {
    echecs++;
    console.log(`ÉCHEC  ${nom}`);
    console.log(`       ${erreur.message.split("\n").slice(0, 4).join(" | ")}`);
  }
}
console.log(`Bilan : ${reussis} réussis, ${echecs} échecs`);
process.exitCode = echecs ? 1 : 0;
