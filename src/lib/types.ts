export interface TaskAttachment {
  id: string
  // Object path in Storage: boards/{boardId}/tasks/{taskId}/{id}
  path: string
  // Download URL (token-based: anyone holding it can read the file)
  url: string
  name: string
  contentType: string
  size: number
  width?: number
  height?: number
  uploadedBy: string
  createdAt: number
}

export interface Task {
  id: string
  title: string
  description: string
  completed: boolean
  createdAt: number
  attachments?: TaskAttachment[]
}

export type ColorTheme = 'white' | 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'pink'

export interface TaskGroup {
  id: string
  title: string
  tasks: Task[]
  position: { x: number; y: number }
  colorTheme: ColorTheme
}

export interface AppState {
  groups: TaskGroup[]
}

export type BoardRole = 'owner' | 'editor' | 'viewer'

export type InviteRole = Exclude<BoardRole, 'owner'>

export interface Board {
  id: string
  ownerId: string
  title: string
  createdAt: number
  updatedAt: number
  archived: boolean
  members: Record<string, BoardRole>
  memberIds: string[]
}

export interface Invite {
  id: string
  boardId: string
  boardTitle: string
  email: string
  role: InviteRole
  invitedBy: string
  inviterName: string
  createdAt: number
}

export interface PublicProfile {
  uid: string
  displayName: string
  photoURL: string | null
}

export interface UserProfile {
  uid: string
  email: string
  displayName: string
  photoURL: string | null
  createdAt: number
  updatedAt: number
}
