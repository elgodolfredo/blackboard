import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  FieldPath,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  arrayRemove,
  arrayUnion,
  type DocumentData,
} from 'firebase/firestore'
import { auth, db } from './firebase'
import { migrateOldColorFormat } from './colorThemeService'
import type {
  Board,
  BoardRole,
  Invite,
  InviteRole,
  PublicProfile,
  Task,
  TaskGroup,
  UserProfile,
} from './types'

// Data model (see firestore.rules):
//   boards/{boardId}                 { ownerId, title, createdAt, updatedAt, archived, members, memberIds }
//   boards/{boardId}/groups/{id}     { title, position, colorTheme, tasks, order, updatedAt, updatedBy }
//   invites/{boardId}_{email}        { boardId, boardTitle, email, role, invitedBy, inviterName, createdAt }
//   users/{uid}                      private profile
//   profiles/{uid}                   public profile (displayName, photoURL)

function currentUid(): string {
  const uid = auth.currentUser?.uid
  if (!uid) throw new Error('Not signed in')
  return uid
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

function toBoard(id: string, data: DocumentData): Board {
  return {
    id,
    ownerId: data.ownerId,
    title: data.title,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    archived: data.archived ?? false,
    members: data.members ?? {},
    memberIds: data.memberIds ?? [],
  }
}

// ---------- groups serialization ----------

interface GroupDoc {
  title: string
  position: { x: number; y: number }
  colorTheme: string
  tasks: Task[]
  order: number
}

function toGroupDoc(group: TaskGroup, order: number): GroupDoc {
  return {
    title: group.title ?? '',
    position: { x: group.position?.x ?? 0, y: group.position?.y ?? 0 },
    colorTheme: group.colorTheme || migrateOldColorFormat(group),
    tasks: (group.tasks ?? []).map((t) => ({
      id: t.id,
      title: t.title ?? '',
      description: t.description ?? '',
      completed: !!t.completed,
      createdAt: t.createdAt ?? Date.now(),
    })),
    order,
  }
}

function fromGroupDoc(id: string, data: DocumentData): TaskGroup & { order: number } {
  return {
    id,
    title: data.title,
    position: data.position,
    colorTheme: data.colorTheme || migrateOldColorFormat(data),
    tasks: data.tasks ?? [],
    order: data.order ?? 0,
  }
}

// ---------- boards ----------

export async function createBoard(userId: string, title: string): Promise<string> {
  const ref = doc(collection(db, 'boards'))
  const now = Date.now()
  await setDoc(ref, {
    ownerId: userId,
    title,
    createdAt: now,
    updatedAt: now,
    archived: false,
    members: { [userId]: 'owner' },
    memberIds: [userId],
  })
  return ref.id
}

// Boards I own or that were shared with me (excluding archived), newest activity first
export function subscribeToUserBoards(
  userId: string,
  callback: (boards: Board[]) => void
): () => void {
  const q = query(
    collection(db, 'boards'),
    where('memberIds', 'array-contains', userId),
    where('archived', '==', false),
    orderBy('updatedAt', 'desc')
  )
  return onSnapshot(
    q,
    (snapshot) => {
      callback(snapshot.docs.map((d) => toBoard(d.id, d.data())))
      // Boards halfway through migration still carry `appState`
      for (const d of snapshot.docs) {
        if (d.data().appState) void finishGroupMigration(d.id, d.data().appState)
      }
    },
    (err) => console.error('Boards subscription error:', err)
  )
}

export interface BoardSnapshot {
  board: Board | null
  groups: TaskGroup[]
}

// Board metadata + its groups subcollection, combined into one callback
export function subscribeToBoardUpdates(
  boardId: string,
  callback: (snapshot: BoardSnapshot) => void
): () => void {
  let board: Board | null = null
  let groups: TaskGroup[] = []
  let unsubscribeGroups: (() => void) | null = null

  const emit = () => callback({ board, groups })

  const startGroups = () => {
    if (unsubscribeGroups) return
    unsubscribeGroups = onSnapshot(
      collection(db, 'boards', boardId, 'groups'),
      (snapshot) => {
        groups = snapshot.docs
          .map((d) => fromGroupDoc(d.id, d.data()))
          .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
          .map(({ order: _order, ...group }) => group)
        emit()
      },
      (err) => console.error('Groups subscription error:', err)
    )
  }

  const unsubscribeBoard = onSnapshot(
    doc(db, 'boards', boardId),
    (snapshot) => {
      if (!snapshot.exists()) {
        board = null
        emit()
        return
      }
      const data = snapshot.data()
      if (!data.members) {
        // Legacy board: migrate it; the next snapshot will carry members
        void migrateLegacyBoard(boardId, data)
        return
      }
      board = toBoard(snapshot.id, data)
      if (data.appState) void finishGroupMigration(boardId, data.appState)
      startGroups()
      emit()
    },
    (err) => {
      console.error('Board subscription error:', err)
      board = null
      emit()
    }
  )

  return () => {
    unsubscribeBoard()
    unsubscribeGroups?.()
  }
}

// Write only the groups that differ from the last synced snapshot.
// Each user touches only the groups they changed, so concurrent edits
// on different groups no longer overwrite each other.
export async function syncBoardGroups(
  boardId: string,
  synced: TaskGroup[],
  next: TaskGroup[]
): Promise<void> {
  const uid = currentUid()
  const now = Date.now()
  const previous = new Map(synced.map((g, i) => [g.id, JSON.stringify(toGroupDoc(g, i))]))
  const nextIds = new Set(next.map((g) => g.id))
  const batch = writeBatch(db)
  let writes = 0

  next.forEach((group, i) => {
    const data = toGroupDoc(group, i)
    if (previous.get(group.id) === JSON.stringify(data)) return
    batch.set(doc(db, 'boards', boardId, 'groups', group.id), {
      ...data,
      updatedAt: now,
      updatedBy: uid,
    })
    writes++
  })

  for (const group of synced) {
    if (!nextIds.has(group.id)) {
      batch.delete(doc(db, 'boards', boardId, 'groups', group.id))
      writes++
    }
  }

  if (writes === 0) return
  batch.update(doc(db, 'boards', boardId), { updatedAt: now })
  await batch.commit()
}

export async function updateBoardTitle(boardId: string, title: string): Promise<void> {
  await updateDoc(doc(db, 'boards', boardId), { title, updatedAt: Date.now() })
}

// Soft delete (archive). Only the owner can do this.
export async function deleteBoard(boardId: string): Promise<void> {
  await updateDoc(doc(db, 'boards', boardId), { archived: true, updatedAt: Date.now() })
}

// ---------- legacy migration ----------
// Old boards: { userId, appState: { groups }, visibility, collaborators }

const migrating = new Set<string>()

async function migrateLegacyBoard(boardId: string, data: DocumentData): Promise<void> {
  const uid = auth.currentUser?.uid
  if (!uid || data.userId !== uid || migrating.has(boardId)) return
  migrating.add(boardId)
  try {
    await updateDoc(doc(db, 'boards', boardId), {
      ownerId: uid,
      members: { [uid]: 'owner' },
      memberIds: [uid],
      archived: data.archived ?? false,
      updatedAt: Date.now(),
      userId: deleteField(),
      visibility: deleteField(),
      collaborators: deleteField(),
    })
  } catch (err) {
    console.error(`Failed to migrate board ${boardId}:`, err)
  } finally {
    migrating.delete(boardId)
  }
  // The groups are moved by finishGroupMigration once the board shows up
  // (with members and appState) in the boards or board subscription.
}

async function finishGroupMigration(
  boardId: string,
  appState: { groups?: TaskGroup[] }
): Promise<void> {
  const key = `groups:${boardId}`
  if (!auth.currentUser || migrating.has(key)) return
  migrating.add(key)
  try {
    const uid = currentUid()
    const now = Date.now()
    const batch = writeBatch(db)
    ;(appState.groups ?? []).forEach((group, i) => {
      batch.set(doc(db, 'boards', boardId, 'groups', group.id), {
        ...toGroupDoc(group, i),
        updatedAt: now,
        updatedBy: uid,
      })
    })
    batch.update(doc(db, 'boards', boardId), { appState: deleteField(), updatedAt: now })
    await batch.commit()
  } catch (err) {
    console.error(`Failed to migrate groups of board ${boardId}:`, err)
  } finally {
    migrating.delete(key)
  }
}

// Migrate every legacy board owned by the user (they are invisible to the
// memberIds query until migrated). Safe to call on every dashboard load.
export async function migrateLegacyBoards(userId: string): Promise<void> {
  const snapshot = await getDocs(query(collection(db, 'boards'), where('userId', '==', userId)))
  await Promise.all(
    snapshot.docs
      .filter((d) => !d.data().members)
      .map((d) => migrateLegacyBoard(d.id, d.data()))
  )
}

// ---------- user profiles ----------

export async function upsertUserProfile(user: {
  uid: string
  email: string
  displayName?: string | null
  photoURL?: string | null
}): Promise<void> {
  const now = Date.now()
  const existing = await getDoc(doc(db, 'users', user.uid))
  const displayName = user.displayName || user.email.split('@')[0]
  const photoURL = user.photoURL || null

  const profile: Omit<UserProfile, 'uid'> = {
    email: user.email,
    displayName,
    photoURL,
    createdAt: existing.exists() ? (existing.data().createdAt ?? now) : now,
    updatedAt: now,
  }

  const batch = writeBatch(db)
  batch.set(doc(db, 'users', user.uid), profile)
  batch.set(doc(db, 'profiles', user.uid), { displayName, photoURL })
  await batch.commit()
}

export async function getUserProfile(uid: string): Promise<UserProfile | null> {
  const snapshot = await getDoc(doc(db, 'users', uid))
  if (!snapshot.exists()) return null
  return { uid: snapshot.id, ...snapshot.data() } as UserProfile
}

// Public profiles of board members (for names/avatars)
export async function getPublicProfiles(uids: string[]): Promise<PublicProfile[]> {
  const snapshots = await Promise.all(uids.map((uid) => getDoc(doc(db, 'profiles', uid))))
  return snapshots
    .filter((s) => s.exists())
    .map((s) => ({
      uid: s.id,
      displayName: s.data()!.displayName,
      photoURL: s.data()!.photoURL ?? null,
    }))
}

// ---------- sharing: invites ----------

function toInvite(id: string, data: DocumentData): Invite {
  return { id, ...data } as Invite
}

export async function inviteToBoard(
  board: Pick<Board, 'id' | 'title'>,
  email: string,
  role: InviteRole
): Promise<void> {
  const user = auth.currentUser
  if (!user) throw new Error('Not signed in')
  const normalized = normalizeEmail(email)
  await setDoc(doc(db, 'invites', `${board.id}_${normalized}`), {
    boardId: board.id,
    boardTitle: board.title,
    email: normalized,
    role,
    invitedBy: user.uid,
    inviterName: user.displayName || user.email || '',
    createdAt: Date.now(),
  })
}

// Invites addressed to me
export function subscribeToMyInvites(
  email: string,
  callback: (invites: Invite[]) => void
): () => void {
  const q = query(collection(db, 'invites'), where('email', '==', normalizeEmail(email)))
  return onSnapshot(
    q,
    (snapshot) => {
      const invites = snapshot.docs.map((d) => toInvite(d.id, d.data()))
      callback(invites.sort((a, b) => b.createdAt - a.createdAt))
    },
    (err) => console.error('Invites subscription error:', err)
  )
}

// Pending invites of a board I own
export function subscribeToBoardInvites(
  boardId: string,
  callback: (invites: Invite[]) => void
): () => void {
  const q = query(
    collection(db, 'invites'),
    where('boardId', '==', boardId),
    where('invitedBy', '==', currentUid())
  )
  return onSnapshot(
    q,
    (snapshot) => callback(snapshot.docs.map((d) => toInvite(d.id, d.data()))),
    (err) => console.error('Board invites subscription error:', err)
  )
}

// Add myself to the board with the invited role and consume the invite
export async function acceptInvite(invite: Invite): Promise<void> {
  const uid = currentUid()
  const batch = writeBatch(db)
  batch.update(
    doc(db, 'boards', invite.boardId),
    new FieldPath('members', uid),
    invite.role,
    'memberIds',
    arrayUnion(uid),
    'updatedAt',
    Date.now()
  )
  batch.delete(doc(db, 'invites', invite.id))
  await batch.commit()
}

// Decline (invitee) or revoke (owner)
export async function deleteInvite(inviteId: string): Promise<void> {
  await deleteDoc(doc(db, 'invites', inviteId))
}

// ---------- sharing: members ----------

export async function changeMemberRole(
  boardId: string,
  uid: string,
  role: InviteRole
): Promise<void> {
  await updateDoc(
    doc(db, 'boards', boardId),
    new FieldPath('members', uid),
    role satisfies BoardRole,
    'updatedAt',
    Date.now()
  )
}

// Owner removes a member, or a member removes themselves (leave)
export async function removeMember(boardId: string, uid: string): Promise<void> {
  await updateDoc(
    doc(db, 'boards', boardId),
    new FieldPath('members', uid),
    deleteField(),
    'memberIds',
    arrayRemove(uid),
    'updatedAt',
    Date.now()
  )
}

export async function leaveBoard(boardId: string): Promise<void> {
  await removeMember(boardId, currentUid())
}
