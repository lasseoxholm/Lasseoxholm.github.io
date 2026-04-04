# Lasseoxholm.github.io
<!DOCTYPE html>
<html lang="da">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title></title>

  <style>
    body {
      margin: 0;
      background: #f1eee6;
      color: #3a3a3a;
      font-family: "Courier New", monospace;
      height: 100vh;
      overflow: hidden;
      display: flex;
      justify-content: center;
      align-items: center;
    }

    .terminal {
      width: 90%;
      max-width: 700px;
      height: 70vh;
      display: flex;
      flex-direction: column;
      justify-content: flex-end;
    }

    .history {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-bottom: 20px;
      overflow: hidden;
      padding-top: 28px;

      -webkit-mask-image: linear-gradient(to top, black 68%, transparent 100%);
      mask-image: linear-gradient(to top, black 68%, transparent 100%);
    }

    .entry {
      opacity: 0.82;
      filter: blur(0px);
      transform: translateY(0);
      transition:
        opacity 6s ease,
        filter 6s ease,
        transform 6s ease,
        color 6s ease;
      white-space: pre-wrap;
      word-break: break-word;
      color: #4a4a4a;
    }

    .entry.fade {
      opacity: 0.04;
      filter: blur(2px);
      transform: translateY(-6px);
      color: #9f998d;
    }

    .line {
      display: flex;
      align-items: center;
      border-top: 1px solid rgba(0, 0, 0, 0.05);
      padding-top: 12px;
    }

    .prompt {
      margin-right: 8px;
      opacity: 0.28;
      user-select: none;
    }

    input {
      background: transparent;
      border: none;
      outline: none;
      color: #3a3a3a;
      font-family: inherit;
      font-size: 18px;
      width: 100%;
      caret-color: transparent;
      padding: 0;
      margin: 0;
    }

    input::placeholder {
      color: #8f897d;
    }

    .cursor {
      width: 7px;
      height: 17px;
      background: #3a3a3a;
      margin-left: 4px;
      animation: blink 1.4s steps(1) infinite;
      opacity: 0.55;
      flex-shrink: 0;
    }

    @keyframes blink {
      50% {
        opacity: 0;
      }
    }

    @media (max-width: 600px) {
      input,
      .entry {
        font-size: 16px;
      }

      .terminal {
        height: 80vh;
      }

      .history {
        padding-top: 20px;
      }
    }
  </style>
</head>
<body>
  <div class="terminal">
    <div class="history" id="history"></div>

    <div class="line">
      <span class="prompt">></span>
      <input type="text" id="input" autofocus />
      <div class="cursor"></div>
    </div>
  </div>

  <script>
    const input = document.getElementById("input");
    const history = document.getElementById("history");

    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        const text = input.value.trim();
        if (!text) return;

        const entry = document.createElement("div");
        entry.className = "entry";
        entry.textContent = text;
        history.appendChild(entry);

        while (history.children.length > 6) {
          history.removeChild(history.firstChild);
        }

        setTimeout(() => {
          entry.classList.add("fade");
        }, 2200);

        setTimeout(() => {
          if (entry.parentNode) {
            entry.remove();
          }
        }, 8600);

        input.value = "";
      }
    });

    document.addEventListener("click", () => {
      input.focus();
    });

    setTimeout(() => {
      input.placeholder = "Any toughts?";
    }, 4500);
  </script>
</body>
</html>
