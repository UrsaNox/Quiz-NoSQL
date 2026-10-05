import { useState } from "react";
import axios from "axios";

function App() {
  const [roomCode, setRoomCode] = useState("");
  const [studentName, setStudentName] = useState("");
  const [message, setMessage] = useState("");

  const joinQuiz = async () => {
    try {
      const response = await axios.post(
        `http://localhost:5000/rooms/${roomCode}/join`,
        {
          studentName: studentName
        }
      );

      setMessage(response.data.message);
    } catch (error) {
      setMessage("Could not join quiz");
    }
  };

  return (
    <div>
      <h1>LiveQuiz</h1>

      <h2>Join Quiz</h2>

      <input
        type="text"
        placeholder="Enter room code"
        value={roomCode}
        onChange={(e) => setRoomCode(e.target.value)}
      />

      <br />
      <br />

      <input
        type="text"
        placeholder="Enter your name"
        value={studentName}
        onChange={(e) => setStudentName(e.target.value)}
      />

      <br />
      <br />

      <button onClick={joinQuiz}>
        Join Quiz
      </button>

      <p>{message}</p>
    </div>
  );
}

export default App;