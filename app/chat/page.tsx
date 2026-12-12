'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { getSocket } from '@/lib/socket'
import { getApiUrl } from '@/lib/api'
import { X, Image as ImageIcon, Send, Loader2, LogOut, MessageSquare, Users, Settings, Menu, Check, CheckCheck, Plus } from 'lucide-react'
import { useAuth } from '../auth-provider'
import { useRouter } from 'next/navigation'
import { ProfileModal } from '@/components/profile-modal'
import { CreateGroupModal, ChatGroup } from '@/components/create-group-modal'

export interface ChatMessage {
  id?: number
  user: string
  userAvatar?: string | null
  text: string
  images?: string[]
  timestamp: number
  isPrivate?: boolean
  senderId?: number
  receiverId?: number | null
  groupId?: number | null
  readAt?: number | null
}

interface ChatUser {
  id: number
  username: string
  avatarUrl?: string | null
}

type ActiveChat =
  | { type: 'dm'; user: ChatUser }
  | { type: 'group'; group: ChatGroup }
  | null

interface TypingPayload {
  username: string
  senderId?: number
  isPrivate?: boolean
  groupId?: number
  all?: boolean
}

const getTypingRoomKey = (isPrivate?: boolean, senderId?: number, groupId?: number | null) => {
  if (groupId != null) return `group:${groupId}`
  if (isPrivate && senderId != null) return `dm:${senderId}`
  return null
}

const removeTypingUser = (
  prev: Record<string, string[]>,
  username: string,
  roomKey?: string
): Record<string, string[]> => {
  if (roomKey) {
    const existing = prev[roomKey]
    if (!existing || !existing.includes(username)) return prev
    const filtered = existing.filter(u => u !== username)
    if (filtered.length === 0) {
      const next = { ...prev }
      delete next[roomKey]
      return next
    }
    return { ...prev, [roomKey]: filtered }
  }

  let changed = false
  const next: Record<string, string[]> = {}
  for (const [key, users] of Object.entries(prev)) {
    if (users.includes(username)) {
      changed = true
      const filtered = users.filter(u => u !== username)
      if (filtered.length > 0) next[key] = filtered
    } else {
      next[key] = users
    }
  }
  return changed ? next : prev
}

// Helper to construct full avatar URL
const getAvatarUrl = (url?: string | null) => {
  if (!url) return null
  if (url.startsWith('http')) return url
  return `${getApiUrl()}${url}`
}

export default function ChatPage() {
  const { user, token, logout, isLoading } = useAuth()
  const router = useRouter()

  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [messageInput, setMessageInput] = useState('')
  const [selectedImages, setSelectedImages] = useState<string[]>([])
  const [isConnected, setIsConnected] = useState(false)
  const [isProfileOpen, setIsProfileOpen] = useState(false)
  const [isCreateGroupOpen, setIsCreateGroupOpen] = useState(false)
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false)

  // Messaging State (Groups & Direct Messages)
  const [activeUserIds, setActiveUserIds] = useState<number[]>([])
  const [allUsers, setAllUsers] = useState<ChatUser[]>([])
  const [groups, setGroups] = useState<ChatGroup[]>([])
  const [activeChat, setActiveChat] = useState<ActiveChat>(null)

  // Typing indicator state: keyed by `group:${groupId}` or `dm:${senderId}`
  const [typingUsersByRoom, setTypingUsersByRoom] = useState<Record<string, string[]>>({})
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const isTypingRef = useRef(false)

  // Unread counts: key is `dm:${userId}` or `group:${groupId}`
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({})

  // Notification permission
  const [notifPermission, setNotifPermission] = useState<NotificationPermission>('default')

  const messagesEndRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const activeChatRef = useRef<ActiveChat>(null)
  const groupsRef = useRef<ChatGroup[]>([])

  const socket = getSocket()

  // Keep refs in sync for socket callbacks
  useEffect(() => {
    activeChatRef.current = activeChat
  }, [activeChat])

  useEffect(() => {
    groupsRef.current = groups
  }, [groups])

  // Request notification permission
  useEffect(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      setNotifPermission(Notification.permission)
      if (Notification.permission === 'default') {
        Notification.requestPermission().then(perm => setNotifPermission(perm))
      }
    }
  }, [])

  // Redirect if not logged in
  useEffect(() => {
    if (!isLoading && !user) {
      router.push('/login')
    }
  }, [user, isLoading, router])

  // Fetch Users & Groups
  useEffect(() => {
    if (!token || !user) return

    fetch(`${getApiUrl()}/api/users`, {
      headers: { Authorization: `Bearer ${token}` }
    })
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data)) {
          setAllUsers(data.filter(u => u.username !== user.username))
        }
      })
      .catch(err => console.error('Failed to load users', err))

    fetch(`${getApiUrl()}/api/groups`, {
      headers: { Authorization: `Bearer ${token}` }
    })
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data)) {
          setGroups(data)
        }
      })
      .catch(err => console.error('Failed to load groups', err))
  }, [token, user])

  // Show browser notification
  const showNotification = useCallback((title: string, body: string) => {
    if (notifPermission !== 'granted') return
    if (document.hasFocus()) return // Don't show if tab is focused and in the right chat

    try {
      const notification = new Notification(title, {
        body,
        icon: '/favicon.ico',
        tag: 'chat-message', // Replace previous notification
      })
      notification.onclick = () => {
        window.focus()
        notification.close()
      }
    } catch {
      // Notification failed silently (e.g. mobile browsers)
    }
  }, [notifPermission])

  // Socket Connection & Events
  useEffect(() => {
    if (!token || !user) return

    socket.auth = { token }
    socket.connect()

    const handleConnect = () => setIsConnected(true)
    const handleDisconnect = () => setIsConnected(false)

    const handleOnlineUsers = (userIds: number[]) => {
      setActiveUserIds(userIds)
    }

    const handleMessage = (msg: ChatMessage) => {
      const current = activeChatRef.current
      const isFromMe = msg.user === user.username

      // Determine if this message belongs to the current view
      const isInCurrentView = (() => {
        if (msg.groupId != null) {
          return current?.type === 'group' && current.group.id === msg.groupId
        }
        if (msg.isPrivate) {
          if (current?.type !== 'dm') return false
          return isFromMe
            ? current.user.id === msg.receiverId
            : current.user.id === msg.senderId
        }
        return false
      })()

      if (!isFromMe) {
        if (isInCurrentView) {
          // In current view — mark as read immediately
          if (msg.isPrivate && msg.senderId) {
            socket.emit('mark-read', { senderId: msg.senderId })
          }
        } else {
          // Not in current view — increment unread count
          const key = msg.groupId != null
            ? `group:${msg.groupId}`
            : (msg.isPrivate && msg.senderId ? `dm:${msg.senderId}` : null)

          if (key) {
            setUnreadCounts(prev => ({
              ...prev,
              [key]: (prev[key] || 0) + 1
            }))
          }

          const groupName = msg.groupId != null
            ? groupsRef.current.find(g => g.id === msg.groupId)?.name || 'Group'
            : ''
          showNotification(
            msg.groupId != null ? `${msg.user} in ${groupName}` : `${msg.user} (DM)`,
            msg.text || '📷 Sent an image'
          )
        }

        // Clear typing indicator for this user in the matching chat
        const roomKey = getTypingRoomKey(msg.isPrivate, msg.senderId, msg.groupId) ?? undefined
        setTypingUsersByRoom(prev => removeTypingUser(prev, msg.user, roomKey))
      }

      // Only append if this message belongs to the current view
      if (isInCurrentView) {
        setMessages(prev => [...prev, msg])
      }
    }

    const handleTyping = (data: TypingPayload | string) => {
      if (typeof data === 'string') return
      if (data.username === user.username || data.senderId === user.id) return

      const roomKey = getTypingRoomKey(data.isPrivate, data.senderId, data.groupId)
      if (!roomKey) return

      setTypingUsersByRoom(prev => {
        const existing = prev[roomKey] || []
        if (existing.includes(data.username)) return prev
        return { ...prev, [roomKey]: [...existing, data.username] }
      })
    }

    const handleStopTyping = (data: TypingPayload | string) => {
      if (typeof data === 'string') {
        setTypingUsersByRoom(prev => removeTypingUser(prev, data))
        return
      }
      if (data.all) {
        setTypingUsersByRoom(prev => removeTypingUser(prev, data.username))
        return
      }
      const roomKey = getTypingRoomKey(data.isPrivate, data.senderId, data.groupId)
      if (!roomKey) return
      setTypingUsersByRoom(prev => removeTypingUser(prev, data.username, roomKey))
    }

    const handleGroupCreated = (newGroup: ChatGroup) => {
      setGroups(prev => (prev.some(g => g.id === newGroup.id) ? prev : [newGroup, ...prev]))
    }

    const handleMessageRead = (data: { readBy: number; readAt: number }) => {
      // Update all messages sent by me to this user as read
      setMessages(prev => prev.map(msg => {
        if (msg.user === user.username && msg.senderId === user.id && !msg.readAt) {
          return { ...msg, readAt: data.readAt }
        }
        return msg
      }))
    }

    socket.on('connect', handleConnect)
    socket.on('disconnect', handleDisconnect)
    socket.on('online-users', handleOnlineUsers)
    socket.on('message', handleMessage)
    socket.on('typing', handleTyping)
    socket.on('stop-typing', handleStopTyping)
    socket.on('group-created', handleGroupCreated)
    socket.on('message-read', handleMessageRead)

    return () => {
      socket.off('connect', handleConnect)
      socket.off('disconnect', handleDisconnect)
      socket.off('online-users', handleOnlineUsers)
      socket.off('message', handleMessage)
      socket.off('typing', handleTyping)
      socket.off('stop-typing', handleStopTyping)
      socket.off('group-created', handleGroupCreated)
      socket.off('message-read', handleMessageRead)
      socket.disconnect()
    }
  }, [token, user, showNotification])

  // Fetch History when switching rooms
  useEffect(() => {
    if (!user || !activeChat) {
      setMessages([])
      return
    }

    setMessages([]) // Clear old messages

    const url = activeChat.type === 'group'
      ? `${getApiUrl()}/api/messages?groupId=${activeChat.group.id}`
      : `${getApiUrl()}/api/messages?userId=${activeChat.user.id}`

    fetch(url, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'x-user-id': user.id.toString()
      }
    })
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data)) setMessages(data)
      })
      .catch(err => console.error('Failed to load history', err))

    // Clear unread count for this chat
    const unreadKey = activeChat.type === 'group'
      ? `group:${activeChat.group.id}`
      : `dm:${activeChat.user.id}`

    setUnreadCounts(prev => {
      if (!(unreadKey in prev)) return prev
      const next = { ...prev }
      delete next[unreadKey]
      return next
    })

    if (activeChat.type === 'dm') {
      socket.emit('mark-read', { senderId: activeChat.user.id })
    }
  }, [activeChat, user, token])

  // Scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, typingUsersByRoom, activeChat])

  const getTypingTarget = useCallback((chat: ActiveChat): { to?: number; groupId?: number } | null => {
    if (!chat) return null
    return chat.type === 'group' ? { groupId: chat.group.id } : { to: chat.user.id }
  }, [])

  const stopTypingNow = useCallback((target: { to?: number; groupId?: number } | null) => {
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current)
      typingTimeoutRef.current = null
    }
    if (isTypingRef.current && target) {
      isTypingRef.current = false
      socket.emit('stop-typing', target)
    } else {
      isTypingRef.current = false
    }
  }, [socket])

  // Stop typing in the previous room when switching chats or unmounting
  useEffect(() => {
    const target = getTypingTarget(activeChat)
    return () => {
      stopTypingNow(target)
    }
  }, [activeChat, getTypingTarget, stopTypingNow])

  // Typing event handler with debounce
  const handleTypingEmit = useCallback(() => {
    const target = getTypingTarget(activeChat)
    if (!target) return

    if (!isTypingRef.current) {
      isTypingRef.current = true
      socket.emit('typing', target)
    }

    // Clear existing timeout
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current)
    }

    // Set new timeout to stop typing after 2s of no input
    typingTimeoutRef.current = setTimeout(() => {
      isTypingRef.current = false
      socket.emit('stop-typing', target)
    }, 2000)
  }, [activeChat, getTypingTarget, socket])

  // Handlers
  const handleSend = () => {
    if (!activeChat || (!messageInput.trim() && selectedImages.length === 0)) return

    const payload = activeChat.type === 'group'
      ? {
          text: messageInput.trim(),
          images: selectedImages.length > 0 ? selectedImages : undefined,
          groupId: activeChat.group.id
        }
      : {
          text: messageInput.trim(),
          images: selectedImages.length > 0 ? selectedImages : undefined,
          receiverId: activeChat.user.id
        }

    socket.emit('message', payload)
    setMessageInput('')
    setSelectedImages([])

    stopTypingNow(getTypingTarget(activeChat))
  }

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setMessageInput(e.target.value)
    if (e.target.value.trim()) {
      handleTypingEmit()
    } else {
      stopTypingNow(getTypingTarget(activeChat))
    }
  }

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    if (files.length === 0) return
    const imageFiles = files.filter(file => file.type.startsWith('image/'))

    const readers = imageFiles.map(file => {
      return new Promise<string>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as string)
        reader.readAsDataURL(file)
      })
    })

    Promise.all(readers).then(res => setSelectedImages(prev => [...prev, ...res]))
    if (e.target) e.target.value = ''
  }

  if (isLoading || !user) return <div className="h-screen flex items-center justify-center bg-indigo-900 text-white"><Loader2 className="animate-spin" /></div>

  // Filter typing users relevant to current view
  const currentTypingRoomKey = activeChat
    ? (activeChat.type === 'group' ? `group:${activeChat.group.id}` : `dm:${activeChat.user.id}`)
    : null
  const relevantTypingUsers = currentTypingRoomKey ? (typingUsersByRoom[currentTypingRoomKey] || []) : []

  const handleGroupCreated = (newGroup: ChatGroup) => {
    setGroups(prev => (prev.some(g => g.id === newGroup.id) ? prev : [newGroup, ...prev]))
    setActiveChat({ type: 'group', group: newGroup })
    setIsMobileSidebarOpen(false)
  }

  // Total unread count for all chats
  const totalUnread = Object.values(unreadCounts).reduce((sum, count) => sum + count, 0)

  return (
    <div className="flex h-screen bg-slate-900 text-white overflow-hidden font-sans">

      {/* Mobile Sidebar Overlay */}
      {isMobileSidebarOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-40 md:hidden"
          onClick={() => setIsMobileSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside className={`w-80 bg-slate-800 border-r border-slate-700 flex flex-col fixed md:relative inset-y-0 left-0 z-50 transform transition-transform duration-300 md:transform-none ${isMobileSidebarOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'
        }`}>
        <div className="p-4 border-b border-slate-700 flex items-center justify-between">
          <h1 className="font-bold text-lg flex items-center gap-2">
            <div className="w-8 h-8 bg-indigo-500 rounded-lg flex items-center justify-center">
              <MessageSquare size={18} />
            </div>
            Chat App
          </h1>
          <button onClick={logout} className="text-slate-400 hover:text-white transition">
            <LogOut size={20} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          <div className="px-3 pt-2 pb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              Group Chats
            </span>
            <button
              onClick={() => setIsCreateGroupOpen(true)}
              className="flex items-center gap-1 text-xs font-medium text-indigo-400 hover:text-indigo-300 bg-indigo-500/10 hover:bg-indigo-500/20 px-2 py-1 rounded-lg transition"
              title="สร้างแชทกลุ่ม"
            >
              <Plus size={14} />
              สร้างกลุ่ม
            </button>
          </div>

          {groups.length === 0 ? (
            <div className="px-3 py-2 text-xs text-slate-500">
              ยังไม่มีแชทกลุ่ม กด &quot;สร้างกลุ่ม&quot; เพื่อเริ่มต้น
            </div>
          ) : (
            groups.map(group => {
              const isSelected = activeChat?.type === 'group' && activeChat.group.id === group.id
              const unread = unreadCounts[`group:${group.id}`] || 0
              return (
                <div
                  key={group.id}
                  onClick={() => {
                    setActiveChat({ type: 'group', group })
                    setIsMobileSidebarOpen(false)
                  }}
                  className={`p-3 rounded-xl cursor-pointer flex items-center gap-3 transition-colors ${isSelected ? 'bg-indigo-600 shadow-md' : 'hover:bg-slate-700'}`}
                >
                  <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${isSelected ? 'bg-indigo-500' : 'bg-slate-700'}`}>
                    <Users size={18} className="text-slate-200" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="font-medium truncate">{group.name}</div>
                    <div className="text-xs text-slate-400 truncate">{group.members.length} members</div>
                  </div>
                  {unread > 0 && (
                    <div className="unread-badge min-w-[20px] h-5 px-1.5 bg-indigo-500 rounded-full flex items-center justify-center text-xs font-bold">
                      {unread}
                    </div>
                  )}
                </div>
              )
            })
          )}

          <div className="px-3 pt-4 pb-2 text-xs font-semibold text-slate-500 uppercase tracking-wider">
            Direct Messages
          </div>

          {allUsers.map(u => {
            const isOnline = activeUserIds.includes(u.id)
            const unread = unreadCounts[`dm:${u.id}`] || 0
            const isSelected = activeChat?.type === 'dm' && activeChat.user.id === u.id
            return (
              <div
                key={u.id}
                onClick={() => {
                  setActiveChat({ type: 'dm', user: u })
                  setIsMobileSidebarOpen(false)
                }}
                className={`p-3 rounded-xl cursor-pointer flex items-center gap-3 transition-colors ${isSelected ? 'bg-indigo-600 shadow-md' : 'hover:bg-slate-700'}`}
              >
                <div className="relative">
                  {u.avatarUrl ? (
                    <img
                      src={getAvatarUrl(u.avatarUrl) || ''}
                      alt={`${u.username} avatar`}
                      className="w-10 h-10 rounded-full object-cover bg-slate-600"
                    />
                  ) : (
                    <div className="w-10 h-10 rounded-full bg-slate-600 flex items-center justify-center font-bold text-slate-300">
                      {u.username.substring(0, 2).toUpperCase()}
                    </div>
                  )}
                  {isOnline && <div className="absolute bottom-0 right-0 w-3 h-3 bg-green-500 rounded-full border-2 border-slate-800"></div>}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-medium truncate">{u.username}</div>
                  <div className="text-xs text-slate-400 truncate">{isOnline ? 'Online' : 'Offline'}</div>
                </div>
                {unread > 0 && (
                  <div className="unread-badge min-w-[20px] h-5 px-1.5 bg-indigo-500 rounded-full flex items-center justify-center text-xs font-bold">
                    {unread}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <div className="p-4 border-t border-slate-700 bg-slate-800/50">
          <div className="flex items-center gap-3">
            {user.avatarUrl ? (
              <img
                src={getAvatarUrl(user.avatarUrl) || ''}
                alt={`${user.username} avatar`}
                className="w-9 h-9 rounded-full object-cover bg-slate-600"
              />
            ) : (
              <div className="w-9 h-9 rounded-full bg-gradient-to-tr from-pink-500 to-indigo-500 flex items-center justify-center font-bold">
                {user.username.substring(0, 2).toUpperCase()}
              </div>
            )}
            <div className="flex-1 overflow-hidden">
              <div className="font-medium truncate">{user.username}</div>
              <div className="text-xs text-emerald-400 flex items-center gap-1">
                <div className="w-1.5 h-1.5 rounded-full bg-emerald-400"></div>
                Online
              </div>
            </div>
            <button
              onClick={() => setIsProfileOpen(true)}
              className="p-2 text-slate-400 hover:text-white hover:bg-slate-700 rounded-full transition"
              title="Edit Profile"
            >
              <Settings size={18} />
            </button>
          </div>
        </div>
      </aside>

      <ProfileModal isOpen={isProfileOpen} onClose={() => setIsProfileOpen(false)} />
      <CreateGroupModal
        isOpen={isCreateGroupOpen}
        onClose={() => setIsCreateGroupOpen(false)}
        users={allUsers}
        activeUserIds={activeUserIds}
        token={token}
        onGroupCreated={handleGroupCreated}
      />

      {/* Main Chat Area */}
      <main className="flex-1 flex flex-col bg-slate-900 relative">
        {/* Mobile Header */}
        <header className="h-16 px-4 border-b border-slate-800 flex items-center justify-between md:hidden bg-slate-800">
          <button
            onClick={() => setIsMobileSidebarOpen(true)}
            className="p-2 hover:bg-slate-700 rounded-lg transition relative"
          >
            <Menu size={24} />
            {totalUnread > 0 && (
              <div className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 bg-red-500 rounded-full flex items-center justify-center text-[10px] font-bold">
                {totalUnread}
              </div>
            )}
          </button>
          <h2 className="font-bold truncate px-2">
            {activeChat
              ? (activeChat.type === 'group' ? activeChat.group.name : activeChat.user.username)
              : 'Chat App'}
          </h2>
          <button onClick={logout} className="p-2 hover:bg-slate-700 rounded-lg transition">
            <LogOut size={20} />
          </button>
        </header>

        {/* Desktop Header */}
        <header className="h-16 px-6 border-b border-slate-800 flex items-center justify-between hidden md:flex bg-slate-900/50 backdrop-blur-md sticky top-0 z-10">
          <div className="flex items-center gap-3">
            {activeChat?.type === 'dm' ? (
              <>
                {activeChat.user.avatarUrl ? (
                  <img
                    src={getAvatarUrl(activeChat.user.avatarUrl) || ''}
                    alt={`${activeChat.user.username} avatar`}
                    className="w-10 h-10 rounded-full object-cover bg-slate-700"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-full bg-slate-700 flex items-center justify-center font-bold">
                    {activeChat.user.username.substring(0, 2).toUpperCase()}
                  </div>
                )}
                <div>
                  <h2 className="font-bold text-lg">{activeChat.user.username}</h2>
                  {relevantTypingUsers.includes(activeChat.user.username) ? (
                    <span className="text-xs text-indigo-400 flex items-center gap-1">
                      typing
                      <span className="flex gap-0.5 ml-0.5">
                        <span className="typing-dot"></span>
                        <span className="typing-dot"></span>
                        <span className="typing-dot"></span>
                      </span>
                    </span>
                  ) : (
                    <span className="text-xs text-slate-400">Private Conversation</span>
                  )}
                </div>
              </>
            ) : activeChat?.type === 'group' ? (
              <>
                <div className="w-10 h-10 rounded-full bg-indigo-600 flex items-center justify-center">
                  <Users size={20} />
                </div>
                <div>
                  <h2 className="font-bold text-lg">{activeChat.group.name}</h2>
                  {relevantTypingUsers.length > 0 ? (
                    <span className="text-xs text-indigo-400 flex items-center gap-1">
                      {relevantTypingUsers.join(', ')} typing
                      <span className="flex gap-0.5 ml-0.5">
                        <span className="typing-dot"></span>
                        <span className="typing-dot"></span>
                        <span className="typing-dot"></span>
                      </span>
                    </span>
                  ) : (
                    <span className="text-xs text-slate-400">
                      {activeChat.group.members.length} members · {activeChat.group.members.map(m => m.username).join(', ')}
                    </span>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="w-10 h-10 rounded-full bg-slate-800 flex items-center justify-center text-slate-400">
                  <MessageSquare size={20} />
                </div>
                <div>
                  <h2 className="font-bold text-lg text-slate-200">เลือกห้องแชท</h2>
                  <span className="text-xs text-slate-400">เลือกแชทกลุ่มหรือเพื่อนจากแถบด้านซ้าย</span>
                </div>
              </>
            )}
          </div>
        </header>

        {/* Messages */}
        {!activeChat ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
            <div className="w-16 h-16 rounded-2xl bg-indigo-600/20 text-indigo-400 flex items-center justify-center mb-4">
              <Users size={32} />
            </div>
            <h3 className="text-xl font-bold text-white mb-2">ยังไม่ได้เลือกห้องแชท</h3>
            <p className="text-slate-400 text-sm max-w-sm mb-6">
              เลือกแชทกลุ่มหรือข้อความส่วนตัวจากแถบด้านซ้าย หรือสร้างแชทกลุ่มใหม่เพื่อคุยกับเพื่อนหลายคนพร้อมกัน
            </p>
            <button
              onClick={() => setIsCreateGroupOpen(true)}
              className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl font-medium transition flex items-center gap-2 shadow-md"
            >
              <Plus size={18} />
              สร้างแชทกลุ่มใหม่
            </button>
          </div>
        ) : (
        <>
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
          {messages.map((msg, i) => {
            const isMe = msg.user === user.username

            return (
              <div key={msg.id || i} className={`flex items-end gap-3 ${isMe ? 'flex-row-reverse' : 'flex-row'}`}>
                {msg.userAvatar ? (
                  <img
                    src={getAvatarUrl(msg.userAvatar) || ''}
                    alt={`${msg.user} avatar`}
                    className="w-8 h-8 rounded-full object-cover shadow-sm shrink-0"
                  />
                ) : (
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shadow-sm shrink-0 ${isMe ? 'bg-indigo-500' : 'bg-slate-600'}`}>
                    {msg.user.substring(0, 2).toUpperCase()}
                  </div>
                )}

                <div className={`flex flex-col ${isMe ? 'items-end' : 'items-start'} max-w-[80%]`}>
                  <div className={`flex items-baseline gap-2 mb-1 ${isMe ? 'flex-row-reverse' : 'flex-row'}`}>
                    <span className="text-sm font-medium text-slate-300">{msg.user}</span>
                    <span className="text-xs text-slate-500">{new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  </div>

                  <div className={`px-4 py-3 rounded-2xl shadow-sm ${isMe ? 'bg-indigo-600 text-white rounded-tr-sm' : 'bg-slate-800 text-slate-200 rounded-tl-sm'}`}>
                    {msg.images && msg.images.map((img, idx) => (
                      <img key={idx} src={img} alt={`Shared image ${idx + 1}`} className="max-w-full rounded-lg mb-2 cursor-pointer hover:opacity-90" onClick={() => window.open(img)} />
                    ))}
                    <p className="whitespace-pre-wrap leading-relaxed">{msg.text}</p>
                  </div>

                  {/* Read Receipt — only show on my messages in private chats */}
                  {isMe && msg.isPrivate && (
                    <div className={`flex items-center gap-0.5 mt-1 read-check ${msg.readAt ? 'text-sky-400' : 'text-slate-500'}`}>
                      {msg.readAt ? (
                        <>
                          <CheckCheck size={14} />
                          <span className="text-[10px]">Read</span>
                        </>
                      ) : (
                        <>
                          <Check size={14} />
                          <span className="text-[10px]">Sent</span>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })}

          {/* Typing Bubble */}
          {relevantTypingUsers.length > 0 && (
            <div className="flex items-end gap-3 typing-bubble">
              <div className="w-8 h-8 rounded-full bg-slate-600 flex items-center justify-center text-xs font-bold shadow-sm shrink-0">
                {relevantTypingUsers[0].substring(0, 2).toUpperCase()}
              </div>
              <div className="flex flex-col items-start">
                <span className="text-xs text-slate-400 mb-1">{relevantTypingUsers.join(', ')}</span>
                <div className="bg-slate-800 px-5 py-3.5 rounded-2xl rounded-tl-sm shadow-sm">
                  <div className="flex gap-1.5 items-center h-4">
                    <span className="typing-dot"></span>
                    <span className="typing-dot"></span>
                    <span className="typing-dot"></span>
                  </div>
                </div>
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Input Area */}
        <div className="p-4 pb-6 bg-slate-900 border-t border-slate-800">
          <div className="max-w-4xl mx-auto bg-slate-800 p-2 rounded-3xl flex items-end gap-2 shadow-lg ring-1 ring-white/10 relative">

            {/* Image Preview */}
            {selectedImages.length > 0 && (
              <div className="absolute bottom-full left-0 mb-4 p-2 bg-slate-800 rounded-xl shadow-xl flex gap-2 overflow-x-auto max-w-full border border-slate-700">
                {selectedImages.map((img, i) => (
                  <div key={i} className="relative group">
                    <img src={img} alt={`Selected image ${i + 1}`} className="h-16 w-16 object-cover rounded-lg" />
                    <button onClick={() => setSelectedImages(prev => prev.filter((_, idx) => idx !== i))} className="absolute -top-2 -right-2 bg-red-500 rounded-full p-0.5"><X size={12} /></button>
                  </div>
                ))}
              </div>
            )}

            <button onClick={() => fileInputRef.current?.click()} className="p-3 text-slate-400 hover:text-white hover:bg-slate-700 rounded-full transition">
              <ImageIcon size={20} />
            </button>
            <input type="file" ref={fileInputRef} hidden multiple accept="image/*" onChange={handleImageSelect} />

            <input
              className="flex-1 bg-transparent border-0 focus:ring-0 text-white placeholder-slate-500 py-3 max-h-32 p-2"
              placeholder={`Message ${activeChat.type === 'group' ? activeChat.group.name : activeChat.user.username}...`}
              value={messageInput}
              onChange={handleInputChange}
              onKeyDown={e => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), handleSend())}
            />

            <button
              onClick={handleSend}
              disabled={!messageInput.trim() && selectedImages.length === 0}
              className="p-3 bg-indigo-600 text-white rounded-full hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed transition shadow-md"
            >
              <Send size={20} />
            </button>
          </div>
        </div>
        </>
        )}

      </main>
    </div>
  )
}