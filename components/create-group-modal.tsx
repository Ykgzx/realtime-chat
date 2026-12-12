'use client'

import { useState, useEffect } from 'react'
import { X, Users, Check, Loader2, Search } from 'lucide-react'
import { getApiUrl } from '@/lib/api'

export interface GroupMemberUser {
  id: number
  username: string
  avatarUrl?: string | null
}

export interface ChatGroup {
  id: number
  name: string
  creatorId: number
  createdAt: number
  members: GroupMemberUser[]
}

interface CreateGroupModalProps {
  isOpen: boolean
  onClose: () => void
  users: GroupMemberUser[]
  activeUserIds: number[]
  token: string | null
  onGroupCreated: (group: ChatGroup) => void
}

const getAvatarUrl = (url?: string | null) => {
  if (!url) return null
  if (url.startsWith('http')) return url
  return `${getApiUrl()}${url}`
}

/** Modal for creating a new group chat and choosing its initial members. */
export function CreateGroupModal({
  isOpen,
  onClose,
  users,
  activeUserIds,
  token,
  onGroupCreated
}: CreateGroupModalProps) {
  const [groupName, setGroupName] = useState('')
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [searchQuery, setSearchQuery] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (isOpen) {
      setGroupName('')
      setSelectedIds([])
      setSearchQuery('')
      setError('')
    }
  }, [isOpen])

  if (!isOpen) return null

  const toggleUser = (userId: number) => {
    setSelectedIds(prev =>
      prev.includes(userId) ? prev.filter(id => id !== userId) : [...prev, userId]
    )
  }

  const filteredUsers = users.filter(u =>
    u.username.toLowerCase().includes(searchQuery.trim().toLowerCase())
  )

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmedName = groupName.trim()
    if (!trimmedName) {
      setError('กรุณาตั้งชื่อกลุ่ม')
      return
    }
    if (selectedIds.length === 0) {
      setError('กรุณาเลือกสมาชิกอย่างน้อย 1 คน')
      return
    }
    if (!token) {
      setError('กรุณาเข้าสู่ระบบใหม่อีกครั้ง')
      return
    }

    setError('')
    setIsSubmitting(true)

    try {
      const res = await fetch(`${getApiUrl()}/api/groups`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          name: trimmedName,
          memberIds: selectedIds
        })
      })

      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error || 'สร้างกลุ่มไม่สำเร็จ')
      }

      onGroupCreated(data)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'สร้างกลุ่มไม่สำเร็จ')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="bg-slate-900 border border-slate-700 p-6 rounded-2xl shadow-2xl max-w-md w-full relative"
        onClick={e => e.stopPropagation()}
      >
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-slate-400 hover:text-white transition"
          aria-label="Close modal"
        >
          <X size={22} />
        </button>

        <div className="flex items-center gap-3 mb-5">
          <div className="w-10 h-10 rounded-xl bg-indigo-600/20 text-indigo-400 flex items-center justify-center">
            <Users size={20} />
          </div>
          <div>
            <h3 className="text-lg font-bold text-white">สร้างแชทกลุ่มใหม่</h3>
            <p className="text-xs text-slate-400">ตั้งชื่อกลุ่มและเลือกสมาชิกที่ต้องการเข้าร่วม</p>
          </div>
        </div>

        {error && (
          <div className="bg-red-500/20 border border-red-500/50 text-red-200 p-3 rounded-xl mb-4 text-sm text-center">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="text-slate-300 text-sm font-medium block mb-1.5">ชื่อกลุ่ม</label>
            <input
              type="text"
              value={groupName}
              onChange={e => setGroupName(e.target.value)}
              placeholder="เช่น ทีมโปรเจกต์, เพื่อนสนิท..."
              className="w-full bg-slate-800 text-white placeholder-slate-500 border border-slate-700 rounded-xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              maxLength={60}
              autoFocus
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-slate-300 text-sm font-medium">เลือกสมาชิก</label>
              <span className="text-xs text-indigo-400 font-medium">
                เลือกแล้ว {selectedIds.length} คน
              </span>
            </div>

            <div className="relative mb-2">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="ค้นหาชื่อผู้ใช้..."
                className="w-full bg-slate-800/80 text-white placeholder-slate-500 border border-slate-700 rounded-xl pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div className="max-h-56 overflow-y-auto space-y-1 pr-1">
              {filteredUsers.length === 0 ? (
                <div className="text-center text-slate-500 text-sm py-6">
                  ไม่พบผู้ใช้
                </div>
              ) : (
                filteredUsers.map(u => {
                  const isSelected = selectedIds.includes(u.id)
                  const isOnline = activeUserIds.includes(u.id)
                  const avatarSrc = getAvatarUrl(u.avatarUrl)

                  return (
                    <button
                      type="button"
                      key={u.id}
                      onClick={() => toggleUser(u.id)}
                      className={`w-full p-2.5 rounded-xl flex items-center gap-3 transition text-left ${
                        isSelected
                          ? 'bg-indigo-600/25 border border-indigo-500/60'
                          : 'bg-slate-800/50 border border-transparent hover:bg-slate-800'
                      }`}
                    >
                      <div className="relative shrink-0">
                        {avatarSrc ? (
                          <img
                            src={avatarSrc}
                            alt={`${u.username} avatar`}
                            className="w-9 h-9 rounded-full object-cover bg-slate-700"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-full bg-slate-700 flex items-center justify-center text-xs font-bold text-slate-300">
                            {u.username.substring(0, 2).toUpperCase()}
                          </div>
                        )}
                        {isOnline && (
                          <span className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-green-500 rounded-full border-2 border-slate-900" />
                        )}
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium text-white truncate">{u.username}</div>
                        <div className="text-xs text-slate-400">
                          {isOnline ? 'Online' : 'Offline'}
                        </div>
                      </div>

                      <div
                        className={`w-5 h-5 rounded-md flex items-center justify-center border transition ${
                          isSelected
                            ? 'bg-indigo-600 border-indigo-500 text-white'
                            : 'border-slate-600 bg-slate-900'
                        }`}
                      >
                        {isSelected && <Check size={14} />}
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl text-sm font-medium text-slate-300 hover:bg-slate-800 transition"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !groupName.trim() || selectedIds.length === 0}
              className="px-5 py-2.5 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed transition flex items-center gap-2"
            >
              {isSubmitting && <Loader2 size={16} className="animate-spin" />}
              สร้างกลุ่ม
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
