const http = require("http");
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");
const { Server } = require("socket.io");
const { createClient } = require("redis");

const Quiz = require("./models/Quiz");
const Result = require("./models/Result");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: "*"
  }
});

const redisClient = createClient({
  url: "redis://localhost:6379"
});

app.use(cors());
app.use(express.json());

const PORT = 5000;
const QUESTION_TIME = 20;
const BASE_POINTS = 500;

// --------------------
// Helper functions
// --------------------

function roomKey(roomCode) {
  return `room:${roomCode}`;
}

function leaderboardKey(roomCode) {
  return `room:${roomCode}:leaderboard`;
}

function questionKey(roomCode) {
  return `room:${roomCode}:question`;
}

function answerKey(roomCode, questionIndex, studentName) {
  return `room:${roomCode}:answer:${questionIndex}:${studentName}`;
}

async function getRoom(roomCode) {
  const roomData = await redisClient.get(roomKey(roomCode));

  if (!roomData) {
    return null;
  }

  return JSON.parse(roomData);
}

async function saveRoom(roomCode, room) {
  await redisClient.set(
    roomKey(roomCode),
    JSON.stringify(room)
  );
}

async function getLeaderboard(roomCode) {
  return await redisClient.zRangeWithScores(
    leaderboardKey(roomCode),
    0,
    -1,
    { REV: true }
  );
}

function publicQuestion(question, index, total) {
  return {
    question: question.question,
    options: question.options,
    questionNumber: index + 1,
    totalQuestions: total
  };
}

async function sendCurrentQuestion(roomCode, room, quiz) {
  const question = quiz.questions[room.currentQuestion];

  room.questionStartedAt = Date.now();
  room.status = "active";

  await saveRoom(roomCode, room);

  io.to(roomCode).emit(
    "questionStarted",
    publicQuestion(
      question,
      room.currentQuestion,
      quiz.questions.length
    )
  );
}

-
// Socket.IO

io.on("connection", (socket) => {
  console.log("A user connected");

  socket.on("join-room", async (roomCode) => {
    const room = await getRoom(roomCode);

    if (!room) {
      socket.emit("errorMessage", "Room not found");
      return;
    }

    socket.join(roomCode);
    console.log(`User joined room: ${roomCode}`);
  });

  socket.on("disconnect", () => {
    console.log("A user disconnected");
  });
});

// Quiz routes

// Create a quiz
app.post("/quizzes", async (req, res) => {
  try {
    const quiz = new Quiz(req.body);
    await quiz.save();

    res.status(201).json(quiz);
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// Get all quizzes
app.get("/quizzes", async (req, res) => {
  try {
    const quizzes = await Quiz.find().sort({ _id: -1 });
    res.json(quizzes);
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// Get one quiz
app.get("/quizzes/:id", async (req, res) => {
  try {
    const quiz = await Quiz.findById(req.params.id);

    if (!quiz) {
      return res.status(404).json({
        message: "Quiz not found"
      });
    }

    res.json(quiz);
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// Room routes

// Teacher creates a room for a quiz
app.post("/rooms", async (req, res) => {
  try {
    const { quizId } = req.body;

    if (!quizId) {
      return res.status(400).json({
        message: "quizId is required"
      });
    }

    const quiz = await Quiz.findById(quizId);

    if (!quiz) {
      return res.status(404).json({
        message: "Quiz not found"
      });
    }

    const roomCode = crypto
      .randomBytes(3)
      .toString("hex")
      .toUpperCase();

    const room = {
      quizId: quiz._id.toString(),
      status: "waiting",
      currentQuestion: 0,
      questionStartedAt: null
    };

    await saveRoom(roomCode, room);
    await redisClient.del(leaderboardKey(roomCode));

    res.status(201).json({
      message: "Room created",
      roomCode,
      quizId: quiz._id
    });
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// Student joins a room
app.post("/rooms/:roomCode/join", async (req, res) => {
  try {
    const roomCode = req.params.roomCode.toUpperCase();
    const { studentName } = req.body;

    if (!studentName || !studentName.trim()) {
      return res.status(400).json({
        message: "Student name is required"
      });
    }

    const room = await getRoom(roomCode);

    if (!room) {
      return res.status(404).json({
        message: "Room not found"
      });
    }

    if (room.status === "finished") {
      return res.status(400).json({
        message: "This quiz has finished"
      });
    }

    const name = studentName.trim();

    await redisClient.sAdd(
      `room:${roomCode}:students`,
      name
    );

    await redisClient.zAdd(
      leaderboardKey(roomCode),
      {
        score: 0,
        value: name
      }
    );

    res.json({
      message: "Student joined",
      roomCode,
      studentName: name
    });
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// Teacher starts the quiz
app.post("/rooms/:roomCode/start", async (req, res) => {
  try {
    const roomCode = req.params.roomCode.toUpperCase();
    const room = await getRoom(roomCode);

    if (!room) {
      return res.status(404).json({
        message: "Room not found"
      });
    }

    const quiz = await Quiz.findById(room.quizId);

    if (!quiz || quiz.questions.length === 0) {
      return res.status(400).json({
        message: "Quiz has no questions"
      });
    }

    room.currentQuestion = 0;

    await sendCurrentQuestion(roomCode, room, quiz);

    res.json({
      message: "Quiz started"
    });
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// Get current question
app.get("/rooms/:roomCode/current", async (req, res) => {
  try {
    const roomCode = req.params.roomCode.toUpperCase();
    const room = await getRoom(roomCode);

    if (!room) {
      return res.status(404).json({
        message: "Room not found"
      });
    }

    const quiz = await Quiz.findById(room.quizId);

    if (!quiz) {
      return res.status(404).json({
        message: "Quiz not found"
      });
    }

    if (room.status !== "active") {
      return res.json({
        status: room.status,
        message: "No active question"
      });
    }

    res.json({
      status: room.status,
      ...publicQuestion(
        quiz.questions[room.currentQuestion],
        room.currentQuestion,
        quiz.questions.length
      )
    });
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// Answer and scoring
app.post("/rooms/:roomCode/answer", async (req, res) => {
  try {
    const roomCode = req.params.roomCode.toUpperCase();
    const { studentName, answer } = req.body;

    if (!studentName || answer === undefined) {
      return res.status(400).json({
        message: "Student name and answer are required"
      });
    }

    const room = await getRoom(roomCode);

    if (!room || room.status !== "active") {
      return res.status(400).json({
        message: "There is no active quiz question"
      });
    }

    const quiz = await Quiz.findById(room.quizId);
    const question = quiz.questions[room.currentQuestion];

    if (!question) {
      return res.status(404).json({
        message: "Question not found"
      });
    }

    const name = studentName.trim();
    const usedAnswerKey = answerKey(
      roomCode,
      room.currentQuestion,
      name
    );

    const alreadyAnswered = await redisClient.exists(
      usedAnswerKey
    );

    if (alreadyAnswered) {
      return res.status(400).json({
        message: "You have already answered this question"
      });
    }

    await redisClient.set(usedAnswerKey, "yes", {
      EX: 3600
    });

    const correct =
      String(answer).trim().toLowerCase() ===
      String(question.answer).trim().toLowerCase();

    let score = 0;
    let speedBonus = 0;

    if (correct) {
      const elapsedSeconds =
        (Date.now() - room.questionStartedAt) / 1000;

      const remainingTime = Math.max(
        0,
        QUESTION_TIME - elapsedSeconds
      );

      speedBonus = Math.round(
        500 * remainingTime / QUESTION_TIME
      );

      score = BASE_POINTS + speedBonus;

      await redisClient.zIncrBy(
        leaderboardKey(roomCode),
        score,
        name
      );
    }

    const leaderboard = await getLeaderboard(roomCode);

    const savedLeaderboard = leaderboard.map((entry) => ({
      studentName: entry.value,
      score: entry.score
    }));

    io.to(roomCode).emit(
      "leaderboardUpdated",
      leaderboard
    );

    res.json({
      message: "Answer submitted",
      correct,
      score,
      speedBonus
    });
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// Leaderboard
app.get("/rooms/:roomCode/leaderboard", async (req, res) => {
  try {
    const roomCode = req.params.roomCode.toUpperCase();
    const room = await getRoom(roomCode);

    if (!room) {
      return res.status(404).json({
        message: "Room not found"
      });
    }

    const leaderboard = await getLeaderboard(roomCode);

    res.json(leaderboard);
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// Next question / finish
app.post("/rooms/:roomCode/next", async (req, res) => {
  try {
    const roomCode = req.params.roomCode.toUpperCase();
    const room = await getRoom(roomCode);

    if (!room) {
      return res.status(404).json({
        message: "Room not found"
      });
    }

    const quiz = await Quiz.findById(room.quizId);

    if (!quiz) {
      return res.status(404).json({
        message: "Quiz not found"
      });
    }

    const nextIndex = room.currentQuestion + 1;

    if (nextIndex >= quiz.questions.length) {
      const leaderboard = await getLeaderboard(roomCode);

      const result = await Result.findOneAndUpdate(
        { roomCode },
        {
          roomCode,
          quizId: quiz._id,
          leaderboard: savedLeaderboard
        },
        {
          upsert: true,
          new: true
        }
      );

      room.status = "finished";
      await saveRoom(roomCode, room);

      io.to(roomCode).emit("quizFinished", leaderboard);

      return res.json({
        message: "Quiz finished",
        result
      });
    }

    room.currentQuestion = nextIndex;

    await sendCurrentQuestion(roomCode, room, quiz);

    res.json({
      message: "Next question started"
    });
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// Get saved final results
app.get("/results/:roomCode", async (req, res) => {
  try {
    const result = await Result.findOne({
      roomCode: req.params.roomCode.toUpperCase()
    });

    if (!result) {
      return res.status(404).json({
        message: "Results not found"
      });
    }

    res.json(result);
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// Home route
app.get("/", (req, res) => {
  res.send("LiveQuiz Server is Working");
});

// Start server
async function startServer() {
  try {
    await mongoose.connect(
      "mongodb://localhost:27017/quiz"
    );

    console.log("MongoDB Connected");

    redisClient.on("error", (error) => {
      console.error("Redis error:", error);
    });

    await redisClient.connect();

    console.log("Redis Connected");

    server.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Could not start server:", error);
    process.exit(1);
  }
}

startServer();
