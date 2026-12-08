<script lang="ts">
  import { untrack } from 'svelte'
  import type { Task, TaskAttachment } from './types'
  import { showConfirm } from './confirmDialogService'
  import { ALLOWED_IMAGE_TYPES, deleteTaskImage, uploadTaskImage, validateImage } from './storageService'

  interface Props {
    task: Task
    boardId: string
    canEdit: boolean
    isOpen: boolean
    onClose: () => void
    onUpdate: (task: Task) => void
    onDelete: () => void
  }

  let { task, boardId, canEdit, isOpen, onClose, onUpdate, onDelete }: Props = $props()

  let editTitle: string = $state(task.title)
  let editDescription: string = $state(task.description)
  let editCompleted: boolean = $state(task.completed)

  interface PendingUpload {
    key: string
    name: string
    progress: number
  }

  let uploads: PendingUpload[] = $state([])
  let uploadError: string | null = $state(null)
  let isDragOver: boolean = $state(false)
  let fileInput: HTMLInputElement | undefined = $state()

  let attachments: TaskAttachment[] = $derived(task.attachments ?? [])

  // Attachments are persisted right away (not on Save), so a cancelled modal
  // never leaves uploaded files without a reference in Firestore.
  async function uploadFiles(files: File[]): Promise<void> {
    if (!canEdit || files.length === 0) return
    uploadError = null

    const valid: File[] = []
    for (const file of files) {
      const error = validateImage(file)
      if (error) uploadError = error
      else valid.push(file)
    }

    await Promise.all(
      valid.map(async (file) => {
        const key = crypto.randomUUID()
        uploads = [...uploads, { key, name: file.name, progress: 0 }]
        try {
          const attachment = await uploadTaskImage(boardId, task.id, file, (progress) => {
            uploads = uploads.map((u) => (u.key === key ? { ...u, progress } : u))
          })
          // Read `task` after the await so concurrent uploads don't drop each other
          onUpdate({ ...task, attachments: [...(task.attachments ?? []), attachment] })
        } catch (err) {
          console.error('Image upload failed:', err)
          uploadError = err instanceof Error ? err.message : 'Upload failed'
        } finally {
          uploads = uploads.filter((u) => u.key !== key)
        }
      })
    )
  }

  function handleFileChange(e: Event): void {
    const input = e.target as HTMLInputElement
    void uploadFiles(Array.from(input.files ?? []))
    input.value = ''
  }

  function handlePaste(e: ClipboardEvent): void {
    const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'))
    if (files.length === 0) return
    e.preventDefault()
    void uploadFiles(files)
  }

  function handleDragOver(e: DragEvent): void {
    if (!canEdit || !e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    isDragOver = true
  }

  function handleDrop(e: DragEvent): void {
    if (!canEdit) return
    e.preventDefault()
    isDragOver = false
    void uploadFiles(Array.from(e.dataTransfer?.files ?? []))
  }

  async function handleRemoveAttachment(attachment: TaskAttachment): Promise<void> {
    const confirmed = await showConfirm({
      title: 'Remove Image',
      message: `Remove "${attachment.name}" from this task?`,
      confirmText: 'Remove',
      cancelText: 'Cancel',
      isDangerous: true,
    })
    if (!confirmed) return
    // Drop the reference first, then the file: worst case is an orphan, never a broken image
    onUpdate({ ...task, attachments: (task.attachments ?? []).filter((a) => a.id !== attachment.id) })
    void deleteTaskImage(attachment.path)
  }

  function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  function handleSave(): void {
    const updatedTask: Task = {
      ...task,
      title: editTitle.trim() || task.title,
      description: editDescription,
      completed: editCompleted,
    }
    onUpdate(updatedTask)
    onClose()
  }

  async function handleDeleteClick(): Promise<void> {
    const confirmed = await showConfirm({
      title: 'Delete Task',
      message: `Are you sure you want to delete "${task.title}"? This action cannot be undone.`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      isDangerous: true,
    })
    if (confirmed) {
      onDelete()
      onClose()
    }
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') onClose()
  }

  // Reset the form only when the modal opens or switches task, not when the
  // task object is replaced (e.g. after an upload), so unsaved edits survive.
  $effect(() => {
    if (!isOpen) return
    void task.id
    untrack(() => {
      editTitle = task.title
      editDescription = task.description
      editCompleted = task.completed
      uploadError = null
    })
  })
</script>

{#if isOpen}
  <div class="modal-overlay" role="presentation" onclick={onClose}>
    <div
      class="modal-content"
      role="dialog"
      aria-modal="true"
      tabindex="0"
      onclick={(e) => e.stopPropagation()}
      onkeydown={handleKeydown}
      onpaste={handlePaste}
      ondragover={handleDragOver}
      ondragleave={() => (isDragOver = false)}
      ondrop={handleDrop}
      class:drag-over={isDragOver}
    >
      <div class="modal-header">
        <h2>Edit Task</h2>
        <button onclick={onClose} class="close-btn">×</button>
      </div>
      <div class="modal-body">
        <div class="form-group">
          <label for="title">Title</label>
          <!-- svelte-ignore a11y_autofocus -->
          <input
            id="title"
            type="text"
            bind:value={editTitle}
            placeholder="Task title"
            autofocus
          />
        </div>
        <div class="form-group">
          <label for="description">Description</label>
          <textarea
            id="description"
            bind:value={editDescription}
            rows="6"
          ></textarea>
        </div>
        <div class="form-group">
          <div class="attachments-header">
            <span class="attachments-label">Images</span>
            {#if canEdit}
              <button
                type="button"
                class="btn btn-small"
                onclick={() => fileInput?.click()}
                title="Add images (you can also paste or drop them here)"
              >
                <i class="fas fa-image"></i> Add
              </button>
              <input
                bind:this={fileInput}
                type="file"
                accept={ALLOWED_IMAGE_TYPES.join(',')}
                multiple
                hidden
                onchange={handleFileChange}
              />
            {/if}
          </div>

          {#if attachments.length > 0 || uploads.length > 0}
            <div class="attachments-grid">
              {#each attachments as attachment (attachment.id)}
                <div class="attachment">
                  <a href={attachment.url} target="_blank" rel="noopener noreferrer" title="{attachment.name} ({formatSize(attachment.size)})">
                    <img src={attachment.url} alt={attachment.name} loading="lazy" />
                  </a>
                  {#if canEdit}
                    <button
                      type="button"
                      class="attachment-remove"
                      onclick={() => handleRemoveAttachment(attachment)}
                      title="Remove image"
                      aria-label="Remove {attachment.name}"
                    ><i class="fas fa-xmark"></i></button>
                  {/if}
                </div>
              {/each}
              {#each uploads as upload (upload.key)}
                <div class="attachment uploading" title="Uploading {upload.name}">
                  <i class="fas fa-spinner fa-spin"></i>
                  <div class="upload-progress" style="width: {Math.round(upload.progress * 100)}%"></div>
                </div>
              {/each}
            </div>
          {:else if canEdit}
            <p class="attachments-hint">Paste, drop or add images</p>
          {/if}

          {#if uploadError}
            <p class="upload-error">{uploadError}</p>
          {/if}
        </div>
        <label class="task-status">
          <input type="checkbox" bind:checked={editCompleted} />
          <span>Completed</span>
        </label>
        <div class="task-created">
          Created: {new Date(task.createdAt).toLocaleString()}
        </div>
      </div>
      <div class="modal-footer">
        <button onclick={handleDeleteClick} class="btn btn-danger" title="Delete task">
          <i class="fas fa-trash"></i> Delete
        </button>
        <div class="footer-actions">
          <button onclick={onClose} class="btn btn-secondary">Cancel</button>
          <button onclick={handleSave} class="btn btn-primary">Save</button>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .modal-overlay {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background-color: rgba(0, 0, 0, 0.5);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000;
  }

  .modal-content {
    background: var(--bg-secondary);
    border-radius: 8px;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.3);
    width: 90%;
    max-width: 500px;
    max-height: 80vh;
    display: flex;
    flex-direction: column;
    z-index: 1001;
  }

  .modal-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 1.5rem;
    border-bottom: 1px solid var(--border-color);
  }

  .modal-header h2 {
    margin: 0;
    font-size: 1.25rem;
    color: var(--text-primary);
  }

  .close-btn {
    background: none;
    border: none;
    font-size: 1.5rem;
    cursor: pointer;
    padding: 0;
    width: 2rem;
    height: 2rem;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-primary);
  }

  .modal-body {
    padding: 1.5rem;
    overflow-y: auto;
    flex: 1;
  }

  .modal-footer {
    padding: 1rem 1.5rem;
    border-top: 1px solid var(--border-color);
    display: flex;
    gap: 0.5rem;
    justify-content: space-between;
  }

  .footer-actions {
    display: flex;
    gap: 0.5rem;
  }

  .form-group {
    margin-bottom: 1rem;
  }

  .form-group label {
    display: block;
    margin-bottom: 0.5rem;
    font-weight: bold;
    color: var(--text-primary);
  }

  .form-group input,
  .form-group textarea {
    width: 100%;
    padding: 0.5rem;
    border: 1px solid var(--border-color);
    border-radius: 4px;
    font-family: inherit;
    font-size: inherit;
    background-color: var(--bg-primary);
    color: var(--text-primary);
  }

  .task-status {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 1rem;
    cursor: pointer;
    color: var(--text-primary);
  }

  .task-created {
    font-size: 0.875rem;
    color: var(--text-secondary);
    margin-bottom: 1rem;
  }

  .btn {
    padding: 0.5rem 1rem;
    border: 2px solid var(--border-color);
    background-color: transparent;
    border-radius: 4px;
    cursor: pointer;
    font-size: inherit;
    color: var(--text-primary);
  }

  .btn:hover {
    background-color: var(--bg-tertiary);
  }

  .btn-small {
    padding: 0.25rem 0.5rem;
    font-size: 0.875rem;
  }

  .modal-content.drag-over {
    outline: 3px dashed var(--border-color);
    outline-offset: -8px;
  }

  .attachments-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 0.5rem;
  }

  .attachments-label {
    font-weight: bold;
    color: var(--text-primary);
  }

  .attachments-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
    gap: 0.5rem;
  }

  .attachment {
    position: relative;
    aspect-ratio: 1;
    border: 1px solid var(--border-color);
    border-radius: 4px;
    overflow: hidden;
    background-color: var(--bg-primary);
  }

  .attachment a,
  .attachment img {
    display: block;
    width: 100%;
    height: 100%;
  }

  .attachment img {
    object-fit: cover;
  }

  /* Overrides the global `button` styles in app.css (padding, border, hover) */
  .attachment-remove {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 1.5rem;
    height: 1.5rem;
    padding: 0;
    border: none;
    border-radius: 50%;
    background-color: rgba(0, 0, 0, 0.6);
    color: white;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 0.75rem;
    line-height: 1;
    cursor: pointer;
    opacity: 0.85;
    transition: opacity 0.15s, background-color 0.15s;
  }

  .attachment-remove:hover:not(:disabled) {
    background-color: rgba(0, 0, 0, 0.85);
    border: none;
    opacity: 1;
  }

  .attachment.uploading {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-secondary);
  }

  .upload-progress {
    position: absolute;
    left: 0;
    bottom: 0;
    height: 4px;
    background-color: var(--text-primary);
    transition: width 0.2s;
  }

  .attachments-hint {
    margin: 0;
    font-size: 0.875rem;
    color: var(--text-secondary);
  }

  .upload-error {
    margin: 0.5rem 0 0;
    font-size: 0.875rem;
    color: var(--error-text);
  }

  .btn-danger {
    border-color: var(--error-text);
    color: var(--error-text);
  }

  .btn-danger:hover {
    background-color: var(--error-bg);
  }


</style>
