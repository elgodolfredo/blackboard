<script lang="ts">
  import type { TaskGroup as TaskGroupType, AppState, TaskGroup } from './types'
  import TaskGroupComponent from './TaskGroup.svelte'
  import { deleteTaskImages } from './storageService'

  interface Props {
    appState: AppState
    boardId: string
    canEdit: boolean
    onUpdateState: (state: AppState) => void
    onUpdateGroupPosition: (group: TaskGroup) => void;
  }

  let { appState, boardId, canEdit, onUpdateState, onUpdateGroupPosition }: Props = $props()

  let draggedGroupId: string | null = $state(null)
  let dragOffset = $state({ x: 0, y: 0 })
  let contextMenu = $state<{ x: number; y: number } | null>(null)
  let boardElement: HTMLDivElement | undefined = $state()
  let modifiedPositionGroup = $state({x: 0, y: 0})
  let hasDragged = $state(false)

  const DRAG_THRESHOLD_PX = 4
  let dragStart = { x: 0, y: 0 }
  let dragHandleElement: Element | null = null

  function handleGroupPointerDown(groupId: string, e: PointerEvent): void {
    if (e.button !== 0) return
    draggedGroupId = groupId
    hasDragged = false
    dragStart = { x: e.clientX, y: e.clientY }
    dragHandleElement = e.currentTarget as Element
    const group = appState.groups.find((g) => g.id === groupId)
    if (group) {
      dragOffset = {
        x: e.clientX - group.position.x,
        y: e.clientY - group.position.y,
      }
    }
  }

  function handlePointerMove(e: PointerEvent): void {
    if (!draggedGroupId) return
    // Released outside the board before the drag started
    if (e.buttons === 0) {
      handlePointerUp()
      return
    }

    if (!hasDragged) {
      // Ignore tiny movements so taps still reach buttons in the header
      const dx = e.clientX - dragStart.x
      const dy = e.clientY - dragStart.y
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
      hasDragged = true
      // Keep receiving events even if the pointer leaves the header/board
      dragHandleElement?.setPointerCapture(e.pointerId)
    }

    modifiedPositionGroup = {
      x: e.clientX - dragOffset.x,
      y: e.clientY - dragOffset.y,
    }

    const foundGroup = appState.groups.find((g) => { return draggedGroupId === g.id })
    if (!foundGroup) return
    onUpdateGroupPosition({ ...foundGroup, position: modifiedPositionGroup })
  }

  function handlePointerUp(): void {
    if (draggedGroupId) {
      if (hasDragged) {
        const updatedGroups = appState.groups.map((g) => {
          if (draggedGroupId === g.id) {
            return {
              ...g,
              position: modifiedPositionGroup,
            }
          }
          return g;
        })
        onUpdateState({ groups: updatedGroups })
      }
      draggedGroupId = null
      hasDragged = false
      dragHandleElement = null
      modifiedPositionGroup = {x: 0, y: 0}
    }
  }

  function openContextMenuAt(clientX: number, clientY: number): void {
    // Get the board container's position to calculate relative coordinates
    if (boardElement) {
      const rect = boardElement.getBoundingClientRect()
      contextMenu = {
        x: clientX - rect.left,
        y: clientY - rect.top
      }
    } else {
      contextMenu = { x: clientX, y: clientY }
    }
  }

  function handleContextMenu(e: MouseEvent): void {
    e.preventDefault()
    e.stopPropagation()
    openContextMenuAt(e.clientX, e.clientY)
  }

  // Long press (touch) opens the same menu as right-click, for mobile
  const LONG_PRESS_MS = 500
  const LONG_PRESS_MOVE_TOLERANCE_PX = 10
  let longPressTimer: ReturnType<typeof setTimeout> | null = null
  let longPressStart = { x: 0, y: 0 }
  let ignoreNextClick = false

  function cancelLongPress(): void {
    if (longPressTimer) {
      clearTimeout(longPressTimer)
      longPressTimer = null
    }
  }

  function handleBoardPointerDown(e: PointerEvent): void {
    ignoreNextClick = false
    if (e.pointerType === 'mouse') return
    // Only on empty board space, not inside a group or the menu itself
    const target = e.target as Element
    if (target.closest('.group-wrapper, .context-menu')) return

    cancelLongPress()
    longPressStart = { x: e.clientX, y: e.clientY }
    const { clientX, clientY } = e
    longPressTimer = setTimeout(() => {
      longPressTimer = null
      ignoreNextClick = true
      openContextMenuAt(clientX, clientY)
    }, LONG_PRESS_MS)
  }

  function handleBoardPointerMove(e: PointerEvent): void {
    if (longPressTimer) {
      const dx = e.clientX - longPressStart.x
      const dy = e.clientY - longPressStart.y
      if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_TOLERANCE_PX) cancelLongPress()
    }
    handlePointerMove(e)
  }

  function handleBoardPointerUp(): void {
    cancelLongPress()
    handlePointerUp()
  }

  function handleBoardClick(): void {
    // The click that follows a long press must not close the menu it opened
    if (ignoreNextClick) {
      ignoreNextClick = false
      return
    }
    handleCloseContextMenu()
  }

  function handleAddGroup(): void {
    if (!contextMenu) return

    const newGroup: TaskGroupType = {
      id: `group-${Date.now()}`,
      title: `Group ${appState.groups.length + 1}`,
      tasks: [],
      position: {
        x: contextMenu.x,
        y: contextMenu.y,
      },
      colorTheme: 'white',
    }

    onUpdateState({ groups: [...appState.groups, newGroup] })
    contextMenu = null
  }

  function handleCloseContextMenu(): void {
    contextMenu = null
  }

  function handleUpdateGroup(
    groupId: string,
    updatedGroup: TaskGroupType
  ): void {
    const updatedGroups = appState.groups.map((g) =>
      g.id === groupId ? updatedGroup : g
    )
    onUpdateState({ groups: updatedGroups })
  }

  function handleDeleteGroup(groupId: string): void {
    const deleted = appState.groups.find((g) => g.id === groupId)
    const updatedGroups = appState.groups.filter((g) => g.id !== groupId)
    onUpdateState({ groups: updatedGroups })
    if (deleted) void deleteTaskImages(deleted.tasks)
  }
</script>

<div
  class="task-board"
  role="main"
  bind:this={boardElement}
  oncontextmenu={handleContextMenu}
  onpointerdown={handleBoardPointerDown}
  onpointermove={handleBoardPointerMove}
  onpointerup={handleBoardPointerUp}
  onpointercancel={handleBoardPointerUp}
  onclick={handleBoardClick}
>
  {#if appState.groups.length === 0}
    <div class="empty-state">
      Right-click or long-press anywhere to create a group
    </div>
  {/if}

  {#each appState.groups as group (group.id)}
    <div
      class="group-wrapper"
      class:dragging={draggedGroupId === group.id}
      style="position: absolute; left: {group.position.x}px; top: {group.position.y}px;"
    >
      <TaskGroupComponent
        {group}
        {boardId}
        {canEdit}
        isBeingDragged={draggedGroupId === group.id}
        onUpdateGroup={(updatedGroup) =>
          handleUpdateGroup(group.id, updatedGroup)}
        onDeleteGroup={() => handleDeleteGroup(group.id)}
        onHeaderPointerDown={(e) => handleGroupPointerDown(group.id, e)}
      />
    </div>
  {/each}

  {#if contextMenu && boardElement}
    {@const boardRect = boardElement.getBoundingClientRect()}
    <div
      class="context-menu"
      style="position: fixed; left: {boardRect.left + contextMenu.x}px; top: {boardRect.top + contextMenu.y}px;"
    >
      <button class="context-menu-item" onclick={handleAddGroup}>
        + Add Group
      </button>
    </div>
  {/if}
</div>

<style>
  .task-board {
    position: relative;
    width: 100%;
    min-height: 100vh;
    background-color: var(--bg-primary);
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    overflow: auto;
  }

  .empty-state {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1rem;
    color: var(--text-secondary);
    font-size: 1.1rem;
  }


  .group-wrapper.dragging {
    z-index: 1000;
  }

  .context-menu {
    background-color: var(--bg-secondary);
    border: 1px solid var(--border-color);
    border-radius: 4px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
    z-index: 10000;
    min-width: 150px;
    padding: 4px 0;
  }

  .context-menu-item {
    display: block;
    width: 100%;
    padding: 0.75rem 1rem;
    background: none;
    border: none;
    text-align: left;
    cursor: pointer;
    color: var(--text-primary);
    font-size: 0.95rem;
    transition: background-color 0.15s;
  }

  .context-menu-item:hover {
    background-color: var(--bg-tertiary);
  }
</style>
