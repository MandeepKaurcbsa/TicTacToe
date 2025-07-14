let boxes = document.querySelectorAll(".box");
let resetBtn = document.querySelector("#reset-btn");
let newGameBtn = document.querySelector("#new-btn");
let msgContainer = document.querySelector(".msg-container");
let msg = document.querySelector("#msg");

let turnO = true; //playerX, playerO
let count = 0; //To Track Draw

const winPatterns = [
  [0, 1, 2],
  [0, 3, 6],
  [0, 4, 8],
  [1, 4, 7],
  [2, 5, 8],
  [2, 4, 6],
  [3, 4, 5],
  [6, 7, 8],
];

const resetGame = () => {
  turnO = true;
  count = 0;
  enableBoxes();
  msgContainer.classList.add("hide");
};

boxes.forEach((box) => {
  box.addEventListener("click", () => {
    if (turnO) {
      //playerO
      box.innerText = "O";
      turnO = false;
    } else {
      //playerX
      box.innerText = "X";
      turnO = true;
    }
    box.disabled = true;
    count++;

    let isWinner = checkWinner();

    if (count === 9 && !isWinner) {
      gameDraw();
    }
  });
});

const gameDraw = () => {
  msg.innerText = `Game was a Draw.`;
  msgContainer.classList.remove("hide");
  disableBoxes();
};

const disableBoxes = () => {
  for (let box of boxes) {
    box.disabled = true;
  }
};

const enableBoxes = () => {
  for (let box of boxes) {
    box.disabled = false;
    box.innerText = "";
  }
};

const showWinner = (winner) => {
  msg.innerText = `Congratulations, Winner is ${winner}`;
  msgContainer.classList.remove("hide");
  disableBoxes();
};

const checkWinner = () => {
  for (let pattern of winPatterns) {
    let pos1Val = boxes[pattern[0]].innerText;
    let pos2Val = boxes[pattern[1]].innerText;
    let pos3Val = boxes[pattern[2]].innerText;

    if (pos1Val != "" && pos2Val != "" && pos3Val != "") {
      if (pos1Val === pos2Val && pos2Val === pos3Val) {
        showWinner(pos1Val);
        return true;
      }
    }
  }
};

newGameBtn.addEventListener("click", resetGame);
resetBtn.addEventListener("click", resetGame);




// *{
//   color: white ;
//   font-family: sans-serif;
//   transition: 0.2s ease-in-out;
//   user-select: none;
// }

// body{
//   background-color: #252a34;
//   width: 100vh;
//   padding-top: 5vh;
//   text-align: center;
//   margin: 0;
//   padding: 0;
// }

// .turn-container{
//   width: 170px;
//   height: 80px;
//   margin: auto;
//   display: grid;
//   grid-template-columns: 1fr 1fr;
//   grid-template-rows: 1fr 1fr;
//   position: relative;
// }

// .turn-container h1{
//   grid-column-start: 1;
//   grid-column-end: 3;
//   margin: 0;
// }

// .align{
//   display: flex;
//   justify-content: center;
//   align-items: center;
// }

// .turn-container .box:nth-child(even){
//   border: 3px solid black;
//   font-size: 2 rem;
//   font-weight: 800;
  
// }

// .bg{
//   position: absolute;
//   width: 85px;
//   height: 40px;
//   background-color: rgb(255, 0, 123);
//   z-index: -1;
//   left: 0;
//   bottom: 0;
// }

// .main-grid{
//   display: grid;
//   grid-template-columns: repeat(3, 1fr);
//   grid-template-rows: repeat(3, 1fr);
//   height: 250px;
//   width: 250px;
//   margin: 30px auto;
//   border: 2px solid black;
 
// }

// .inbox{
//   cursor: pointer;
//   font-size: 2rem;
//   font-weight: 700;
//   border: 2px solid black;
// }

// .inbox:hover{
//   background-color: rgb(255, 0, 123);
// }

// #reset{
//   background-color: rgb(255, 0, 123);
//   padding: 10px 25px;
//   border: none;
//   font-size: 1.5rem;
//   border-radius: 5px;
//   cursor: pointer;
//   display: none;
// }

// #reset:hover{
//   padding: 10px 40px;
//   background-color: #08d9d6;
//   color: black;
// }