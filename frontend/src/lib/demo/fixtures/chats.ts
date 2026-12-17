import { serializeEnvelope, type MessageEnvelope } from '$lib/envelope';
import type { ConversationMeta, StoredMessage } from '$lib/db/types';
import { DEMO_NOW_MS, minutesAgo } from '../clock';
import { CHANNEL_CONVERSATION_PREFIX } from '$lib/utils/chat/rawId';
import { DEMO_PEOPLE, DEMO_USER } from './people';

const cid = (n: number): string => `d4000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface DemoChat {
  id: string;
  name: string;
  isGroup: boolean;
  /** `[who (index into DEMO_PEOPLE), minutes ago, text]`, oldest first. */
  lines: Array<[number, number, string]>;
}

const CHATS: DemoChat[] = [
  {
    id: cid(1),
    name: DEMO_PEOPLE[1].displayName,
    isGroup: false,
    lines: [
      [1, 190, 'Salut ! Tu as vu le sujet du TP de jeudi ?'],
      [0, 185, 'Oui, il faut le rendre avant dimanche.'],
      [1, 180, 'On se met ensemble à la bibliothèque demain ?'],
      [0, 175, 'Parfait, 14 h ça te va ?'],
      [1, 12, "Je serai là. J'apporte le café !"],
    ],
  },
  {
    id: cid(2),
    name: 'Soirée de rentrée (orga)',
    isGroup: true,
    lines: [
      [2, 300, 'On a validé la salle pour vendredi.'],
      [3, 290, "Super. Qui s'occupe de la sono ?"],
      [0, 280, "Je peux m'en charger."],
      [2, 45, 'Merci Camille ! Je mets la liste des courses dans le dossier partagé.'],
    ],
  },
  {
    id: cid(3),
    name: DEMO_PEOPLE[4].displayName,
    isGroup: false,
    lines: [
      [4, 1500, 'Merci pour les photos de dimanche !'],
      [0, 1490, "Avec plaisir, il y en a d'autres à venir."],
    ],
  },
  {
    id: `${CHANNEL_CONVERSATION_PREFIX}d6100000-0000-4000-8000-000000000001`,
    name: 'général',
    isGroup: true,
    lines: [
      [2, 2000, 'Bienvenue dans la promo ! Présentez-vous ici.'],
      [3, 1900, 'Salut à tous, Noa, première année.'],
      [6, 1800, "Quelqu'un a les slides du cours d'intro ?"],
      [0, 1700, 'Ils sont dans le dossier partagé du canal entraide-cours.'],
      [2, 60, 'Rappel : la soirée de rentrée est vendredi.'],
    ],
  },
  {
    id: cid(4),
    name: 'Groupe projet fictif',
    isGroup: true,
    lines: [
      [5, 3000, 'Réunion lundi à 10 h, salle fictive 204.'],
      [6, 2990, 'Noté.'],
    ],
  },
];

/** The conversations the demo seeds into the local store at sign-in, newest first. */
export function demoConversations(): ConversationMeta[] {
  return CHATS.map((c) => {
    const last = c.lines[c.lines.length - 1];
    return {
      id: c.id,
      name: c.name,
      lifecycle: 'active' as const,
      updatedAt: DEMO_NOW_MS - last[1] * 60_000,
      // Begun inside this device's retention window: nothing older exists, so the reader never asks a peer.
      startedAt: DEMO_NOW_MS - (c.lines[0][1] + 60) * 60_000,
      hasRealMessage: true,
    };
  });
}

/** Every message of the demo's conversations, as the local store holds them. */
export function demoMessages(): StoredMessage[] {
  return CHATS.flatMap((c) =>
    c.lines.map(([who, ago, text], i): StoredMessage => {
      const env: MessageEnvelope = { kind: 'text', text };
      const sender = who === 0 ? DEMO_USER.id : DEMO_PEOPLE[who].id;
      const at = Date.parse(minutesAgo(ago));
      return {
        id: `d5000000-0000-4000-8000-${c.id.slice(-6)}${String(i).padStart(6, '0')}`,
        conversationId: c.id,
        senderId: sender,
        content: serializeEnvelope(env),
        timestamp: at,
        serverTimestamp: at,
      };
    })
  );
}

/** The user ids that speak in conversation `id` (the viewer included): its roster for the demo. */
export function demoParticipants(id: string): string[] {
  const chat = CHATS.find((c) => c.id === id);
  if (!chat) return [];
  const who = new Set([0, ...chat.lines.map(([w]) => w)]);
  return [...who].map((w) => DEMO_PEOPLE[w].id);
}
