import express from 'express'
import http from 'http'
import { Server } from 'socket.io'
import next from 'next'
import cors from 'cors'
import dotenv from 'dotenv'
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import multer from 'multer'
import path from 'path'
import fs from 'fs'
import { networkInterfaces } from 'os'

dotenv.config()

const dev = process.env.NODE_ENV !== 'production'
const app = next({ dev })
const handle = app.getRequestHandler()

const prisma = new PrismaClient()
const PORT = process.env.PORT || 3000
const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret'

// Helper: Get LAN IP (for logging)
const getLocalIpAddress = () => {
    const nets = networkInterfaces()
    for (const name of Object.keys(nets)) {
        for (const net of nets[name] || []) {
            if (net.family === 'IPv4' && !net.internal) {
                return net.address
            }
        }
    }
    return 'localhost'
}

app.prepare().then(() => {
    const server = express()
    const httpServer = http.createServer(server)
    const io = new Server(httpServer, {
        cors: {
            origin: "*", // Allow all for mobile/LAN access
            methods: ["GET", "POST"]
        }
    })

    // Middleware
    server.use(cors())
    server.use(express.json())
    server.use('/uploads', express.static(path.join(process.cwd(), 'uploads')))

    // Multer Config
    const storage = multer.diskStorage({
        destination: (req, file, cb) => {
            const uploadDir = path.join(process.cwd(), 'uploads')
            if (!fs.existsSync(uploadDir)) {
                fs.mkdirSync(uploadDir, { recursive: true })
            }
            cb(null, uploadDir)
        },
        filename: (req, file, cb) => {
            cb(null, Date.now() + path.extname(file.originalname))
        }
    })
    const upload = multer({ storage })

    // Types
    interface JwtPayload {
        userId: number
        username: string
        avatarUrl?: string | null
    }

    // Middleware: Auth
    const authenticateToken = (req: express.Request, res: express.Response, next: express.NextFunction) => {
        const authHeader = req.headers['authorization']
        const token = authHeader && authHeader.split(' ')[1]
        if (!token) return res.sendStatus(401)
        jwt.verify(token, JWT_SECRET, (err, user) => {
            if (err) return res.sendStatus(403)
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                ; (req as any).user = user
            next()
        })
    }

    /* ===========================
       API ROUTES
       =========================== */

    // Upload Avatar
    server.post('/api/users/avatar', upload.single('avatar'), (req, res) => {
        try {
            if (!req.file) {
                return res.status(400).json({ error: 'No file uploaded' })
            }
            const filename = req.file.filename
            const avatarUrl = `/uploads/${filename}`
            console.log('File uploaded:', avatarUrl)
            res.json({ avatarUrl })
        } catch (error) {
            console.error('Upload error:', error)
            res.status(500).json({ error: 'Upload failed' })
        }
    })

    // Register
    server.post('/api/auth/register', async (req: express.Request, res: express.Response) => {
        try {
            const { username, password, avatarUrl } = req.body
            if (!username || !password) return res.status(400).json({ error: 'Username and password required' })
            const existingUser = await prisma.user.findUnique({ where: { username } })
            if (existingUser) return res.status(400).json({ error: 'Username already taken' })
            const hashedPassword = await bcrypt.hash(password, 10)
            const user = await prisma.user.create({
                data: { username, password: hashedPassword, avatarUrl },
            })
            const token = jwt.sign({ userId: user.id, username: user.username, avatarUrl: user.avatarUrl }, JWT_SECRET, { expiresIn: '7d' })
            res.json({ token, user: { id: user.id, username: user.username, avatarUrl: user.avatarUrl } })
        } catch (error) {
            console.error('Register error:', error)
            res.status(500).json({ error: 'Registration failed' })
        }
    })

    // Login
    server.post('/api/auth/login', async (req: express.Request, res: express.Response) => {
        try {
            const { username, password } = req.body
            const user = await prisma.user.findUnique({ where: { username } })
            if (!user || !(await bcrypt.compare(password, user.password))) {
                return res.status(401).json({ error: 'Invalid credentials' })
            }
            const token = jwt.sign({ userId: user.id, username: user.username, avatarUrl: user.avatarUrl }, JWT_SECRET, { expiresIn: '7d' })
            res.json({ token, user: { id: user.id, username: user.username, avatarUrl: user.avatarUrl } })
        } catch (error) {
            console.error('Login error:', error)
            res.status(500).json({ error: 'Login failed' })
        }
    })

    // Update Profile
    server.put('/api/users/profile', authenticateToken, async (req: express.Request, res: express.Response) => {
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const reqUser = (req as any).user
            console.log('[DEBUG] Updating profile for:', reqUser.username, 'Body:', req.body)
            const { username, avatarUrl } = req.body
            const userId = reqUser.userId
            if (!username) return res.status(400).json({ error: 'Username required' })
            if (username !== reqUser.username) {
                const existing = await prisma.user.findUnique({ where: { username } })
                if (existing) return res.status(400).json({ error: 'Username taken' })
            }
            const updatedUser = await prisma.user.update({
                where: { id: userId },
                data: { username, avatarUrl },
            })
            const token = jwt.sign({ userId: updatedUser.id, username: updatedUser.username, avatarUrl: updatedUser.avatarUrl }, JWT_SECRET, { expiresIn: '7d' })
            res.json({ token, user: { id: updatedUser.id, username: updatedUser.username, avatarUrl: updatedUser.avatarUrl } })
        } catch (error) {
            console.error('Profile update error:', error)
            res.status(500).json({ error: 'Update failed' })
        }
    })

    const formatGroup = (group: {
        id: number
        name: string
        creatorId: number
        createdAt: Date
        members: { user: { id: number; username: string; avatarUrl: string | null } }[]
    }) => ({
        id: group.id,
        name: group.name,
        creatorId: group.creatorId,
        createdAt: group.createdAt.getTime(),
        members: group.members.map(m => m.user)
    })

    // Get All Users (for sidebar)
    server.get('/api/users', async (req: express.Request, res: express.Response) => {
        try {
            const users = await prisma.user.findMany({
                select: { id: true, username: true, avatarUrl: true },
                orderBy: { username: 'asc' }
            })
            res.json(users)
        } catch (error) {
            console.error('Fetch users error:', error)
            res.status(500).json({ error: 'Failed to fetch users' })
        }
    })

    // Get User's Groups
    server.get('/api/groups', authenticateToken, async (req: express.Request, res: express.Response) => {
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const reqUser = (req as any).user as JwtPayload
            const groups = await prisma.group.findMany({
                where: {
                    members: { some: { userId: reqUser.userId } }
                },
                include: {
                    members: {
                        include: {
                            user: { select: { id: true, username: true, avatarUrl: true } }
                        }
                    }
                },
                orderBy: { createdAt: 'desc' }
            })
            res.json(groups.map(formatGroup))
        } catch (error) {
            console.error('Fetch groups error:', error)
            res.status(500).json({ error: 'Failed to fetch groups' })
        }
    })

    // Create Group Chat
    server.post('/api/groups', authenticateToken, async (req: express.Request, res: express.Response) => {
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const reqUser = (req as any).user as JwtPayload
            const { name, memberIds } = req.body as { name?: string; memberIds?: number[] }
            const trimmedName = typeof name === 'string' ? name.trim() : ''

            if (!trimmedName) {
                return res.status(400).json({ error: 'Group name is required' })
            }

            const rawIds = Array.isArray(memberIds)
                ? memberIds.map(Number).filter(id => Number.isInteger(id) && id > 0)
                : []
            const uniqueMemberIds = Array.from(new Set([reqUser.userId, ...rawIds]))

            if (uniqueMemberIds.length < 2) {
                return res.status(400).json({ error: 'Please select at least 1 member' })
            }

            const group = await prisma.group.create({
                data: {
                    name: trimmedName,
                    creatorId: reqUser.userId,
                    members: {
                        create: uniqueMemberIds.map(userId => ({ userId }))
                    }
                },
                include: {
                    members: {
                        include: {
                            user: { select: { id: true, username: true, avatarUrl: true } }
                        }
                    }
                }
            })

            const payload = formatGroup(group)
            const roomName = `group:${group.id}`

            for (const memberId of uniqueMemberIds) {
                const memberSocketId = onlineUsers.get(memberId)
                if (memberSocketId) {
                    io.sockets.sockets.get(memberSocketId)?.join(roomName)
                    io.to(memberSocketId).emit('group-created', payload)
                }
            }

            res.status(201).json(payload)
        } catch (error) {
            console.error('Create group error:', error)
            res.status(500).json({ error: 'Failed to create group' })
        }
    })

    // Get Message History (DM or Group)
    server.get('/api/messages', authenticateToken, async (req: express.Request, res: express.Response) => {
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const reqUser = (req as any).user as JwtPayload
            const { userId, groupId } = req.query

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            let whereClause: any

            if (groupId) {
                const gid = parseInt(String(groupId))
                if (Number.isNaN(gid)) return res.status(400).json({ error: 'Invalid groupId' })

                const membership = await prisma.groupMember.findUnique({
                    where: { groupId_userId: { groupId: gid, userId: reqUser.userId } }
                })
                if (!membership) return res.status(403).json({ error: 'Not a member of this group' })

                whereClause = { groupId: gid }
            } else if (userId) {
                const partnerId = parseInt(String(userId))
                if (Number.isNaN(partnerId)) return res.status(400).json({ error: 'Invalid userId' })

                whereClause = {
                    groupId: null,
                    OR: [
                        { senderId: reqUser.userId, receiverId: partnerId },
                        { senderId: partnerId, receiverId: reqUser.userId }
                    ]
                }
            } else {
                return res.json([])
            }

            const messages = await prisma.message.findMany({
                where: whereClause,
                include: { sender: { select: { username: true, avatarUrl: true } } },
                orderBy: { createdAt: 'asc' },
                take: 100
            })

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const formatted = messages.map((m: any) => ({
                id: m.id,
                user: m.sender.username,
                userAvatar: m.sender.avatarUrl,
                text: m.content,
                images: m.images ? JSON.parse(m.images) : undefined,
                timestamp: m.createdAt.getTime(),
                isPrivate: m.isPrivate,
                senderId: m.senderId,
                receiverId: m.receiverId,
                groupId: m.groupId
            }))

            res.json(formatted)
        } catch (error) {
            console.error('Fetch messages error:', error)
            res.status(500).json({ error: 'Failed to fetch messages' })
        }
    })

    /* ===========================
       SOCKET.IO
       =========================== */
    const onlineUsers = new Map<number, string>() // { userId -> socketId }

    io.on('connection', async (socket) => {
        const token = socket.handshake.auth.token
        if (!token) return socket.disconnect()

        let user: JwtPayload
        try {
            user = jwt.verify(token, JWT_SECRET) as JwtPayload
        } catch (err) {
            console.error('Socket auth error:', err)
            return socket.disconnect()
        }

        onlineUsers.set(user.userId, socket.id)
        io.emit('online-users', Array.from(onlineUsers.keys()))

        // Join rooms for all groups the user belongs to
        const userGroups = await prisma.groupMember.findMany({
            where: { userId: user.userId },
            select: { groupId: true }
        })
        for (const membership of userGroups) {
            socket.join(`group:${membership.groupId}`)
        }

        socket.on('message', async (data: { text: string; to?: number; receiverId?: number; groupId?: number; images?: string[] }) => {
            try {
                const groupId = data.groupId ? Number(data.groupId) : null
                const receiverId = !groupId && (data.receiverId || data.to) ? Number(data.receiverId || data.to) : null

                if (!groupId && !receiverId) return

                if (groupId) {
                    const membership = await prisma.groupMember.findUnique({
                        where: { groupId_userId: { groupId, userId: user.userId } }
                    })
                    if (!membership) return
                    socket.join(`group:${groupId}`)
                }

                const newMessage = await prisma.message.create({
                    data: {
                        content: data.text || '',
                        senderId: user.userId,
                        isPrivate: Boolean(receiverId),
                        receiverId,
                        groupId,
                        images: data.images ? JSON.stringify(data.images) : null
                    },
                    include: { sender: { select: { username: true, avatarUrl: true } } }
                })

                const msgPayload = {
                    id: newMessage.id,
                    user: user.username,
                    userAvatar: user.avatarUrl,
                    text: newMessage.content,
                    images: data.images,
                    timestamp: newMessage.createdAt.getTime(),
                    isPrivate: newMessage.isPrivate,
                    senderId: user.userId,
                    receiverId,
                    groupId
                }

                if (groupId) {
                    io.to(`group:${groupId}`).emit('message', msgPayload)
                } else if (receiverId) {
                    const receiverSocketId = onlineUsers.get(receiverId)
                    if (receiverSocketId) {
                        io.to(receiverSocketId).emit('message', msgPayload)
                    }
                    socket.emit('message', msgPayload)
                }
            } catch (error) {
                console.error('Message save error:', error)
            }
        })

        const emitTypingState = (event: 'typing' | 'stop-typing', data: { to?: number; groupId?: number }) => {
            if (data?.groupId) {
                const gid = Number(data.groupId)
                socket.to(`group:${gid}`).emit(event, {
                    username: user.username,
                    senderId: user.userId,
                    isPrivate: false,
                    groupId: gid
                })
            } else if (data?.to) {
                const receiverSocketId = onlineUsers.get(Number(data.to))
                if (receiverSocketId) {
                    io.to(receiverSocketId).emit(event, {
                        username: user.username,
                        senderId: user.userId,
                        isPrivate: true
                    })
                }
            }
        }

        socket.on('typing', (data: { to?: number; groupId?: number }) => {
            emitTypingState('typing', data)
        })

        socket.on('stop-typing', (data: { to?: number; groupId?: number }) => {
            emitTypingState('stop-typing', data)
        })

        socket.on('disconnect', () => {
            onlineUsers.delete(user.userId)
            socket.broadcast.emit('stop-typing', {
                username: user.username,
                senderId: user.userId,
                all: true
            })
            io.emit('online-users', Array.from(onlineUsers.keys()))
        })
    })

    // Next.js Handler (Fallthrough)
    server.use((req, res) => {
        return handle(req, res)
    })

    // Bind to 0.0.0.0 to allow access from mobile devices on LAN
    httpServer.listen(Number(PORT), '0.0.0.0', () => {
        const localIp = getLocalIpAddress()
        console.log(`> Ready on http://localhost:${PORT}`)
        console.log(`> Network: http://${localIp}:${PORT}`)
        console.log(`\n📱 Mobile Access:`)
        console.log(`   Open http://${localIp}:${PORT} on your mobile device`)
        console.log(`   (Make sure mobile is on the same WiFi network)\n`)
    })
})
