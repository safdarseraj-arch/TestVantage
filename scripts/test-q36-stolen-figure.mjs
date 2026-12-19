// Focused test: real FIITJEE S2 OCR layout (opyq 1wo2ske) - Q37 stem crop glued after Q36 Sol.
import assert from 'node:assert/strict'
import { healCardSolutionFigures } from '../src/utils/extendTruncatedStem.js'

const URL15 =
  'https://cdn.mathpix.com/cropped/f53e8ce3-d097-4405-a7c6-a10c2f1f6367-15.jpg?height=351&width=551&top_left_y=998&top_left_x=1236'
const source = String.raw`\begin{itemize}
\item[35.] In an a.c. circuit, voltage and current are given by:
(1) 10 W
(2) 2.5 W
(3) 25 W
(4) 5 W
\end{itemize}

Ans. (2)
Sol. $\mathrm{P}_{\mathrm{av}}=\frac{\mathrm{V}_{0} \mathrm{I}_{0} \cos \phi}{2}=2.5$ watt
\begin{itemize}
\item[] *36. A stone of mass 900 g is tied to a string and moved in a vertical circle of radius 1 m making 10 rpm. The tension in the string, when the stone is at the lowest point is (if $\pi^{2}=9.8$ and $\mathrm{g}=9.8 \mathrm{~m} / \mathrm{s}^{2}$ ):
(1) 17.8 N
(2) 8.82 N
(3) 97 N
(4) 9.8 N
\end{itemize}

Ans. (4)
\begin{itemize}
\item[] Sol.
$$\begin{aligned}
& \mathrm{T}-\mathrm{mg}=\mathrm{m} \ell \omega^{2} \\
& \mathrm{~T}=\mathrm{mg}+\mathrm{m} \ell \omega^{2} \\
& \mathrm{~T}=9.8 \mathrm{~N} .
\end{aligned}$$
![](${URL15})
\item[37.] In the given circuit, the current in resistance $\mathrm{R}_{3}$ is:
(1) 2.5 A
(2) 1 A
(3) 1.5 A
(4) 2 A
\end{itemize}

Ans. (2)
\begin{itemize}
\item[] Sol.
$$\begin{aligned}
& R_{e q .}=2+2+1=5 \Omega \\
& i=10 / 5=2 \mathrm{~A}
\end{aligned}$$
\item[] *38. A particle is moving in a straight line.
(1) 6 m/s
(2) 10 m/s
(3) 8 m/s
(4) 4 m/s
\end{itemize}

Ans. (3)
`.replace('${URL15}', URL15)

const tensionSol = String.raw`$$\begin{aligned}
& \mathrm{T}-\mathrm{mg}=\mathrm{m} \ell \omega^{2} \\
& \mathrm{~T}=\mathrm{mg}+\mathrm{m} \ell \omega^{2} \\
& \mathrm{~T}=9.8 \mathrm{~N} .
\end{aligned}$$`

for (const form of [`![](${URL15})`, `\\includegraphics{${URL15}}`]) {
  const q = { printedNumber: 36, questionNumber: 36, solution: `${tensionSol}\n${form}` }
  const out = healCardSolutionFigures(q, source, null)
  assert.ok(!out.solution.includes('f53e8ce3'), `stolen crop still in Q36 Sol. (${form.slice(0, 14)})`)
  assert.ok(out.solution.includes('9.8'), 'Sol. text must survive')
}
console.log('PASS q36 stolen figure dropped')

const KEEP =
  'https://cdn.mathpix.com/cropped/c7fbb1eb-f08a-46e8-8a23-25846e3ae99b-10.jpg?height=317&width=370&top_left_y=869&top_left_x=1279'
const keepSource = String.raw`Q. 11 The value of C is ____.
Sol. 100.00
Impedance of circuit Z = 40 ohm
![](${KEEP})
Q. 12 The value of phi is ____.
Sol. 60.00
`.replace('${KEEP}', KEEP)
const kept = healCardSolutionFigures(
  {
    printedNumber: 11,
    questionNumber: 11,
    text: 'The value of C is ____.',
    solution: `Impedance of circuit Z = 40 ohm\n\\includegraphics{${KEEP}}`,
  },
  keepSource,
  null,
)
assert.match(String(kept.solution), /c7fbb1eb/, 'booklet solution diagram just before the next question stays')
console.log('PASS booklet solution figure before next question stays')

const Q1SOL =
  'https://cdn.mathpix.com/cropped/b30e3ef0-a417-4479-9e03-6ec804e6bc41-01.jpg?height=337&width=542&top_left_y=2046&top_left_x=1164'
const Q2STEM =
  'https://cdn.mathpix.com/cropped/b30e3ef0-a417-4479-9e03-6ec804e6bc41-02.jpg?height=268&width=432&top_left_y=425&top_left_x=863'
const q1Source = String.raw`Q. 1 A football of radius R is kept on a hole.
![](${'Q1STEM'})
Sol. At the verge of toppling, N1 = 0
![](${Q1SOL})
Q. 2 A light disc is free to rotate as shown in the figure.
![](${Q2STEM})
Sol. flux is decreasing.
`.replace('${Q1STEM}', 'https://cdn.mathpix.com/cropped/b30e3ef0-a417-4479-9e03-6ec804e6bc41-01.jpg?height=254&width=515&top_left_y=1504&top_left_x=807')
const q1Kept = healCardSolutionFigures(
  {
    printedNumber: 1,
    questionNumber: 1,
    text: 'A football of radius R is kept on a hole as shown in the figure below.',
    solution: `At the verge of toppling, N1 = 0\n![](${Q1SOL})`,
  },
  q1Source,
  null,
)
assert.match(String(q1Kept.solution), /top_left_y=2046/, 'solution figure stays when the next stem already has its own figure')
console.log('PASS solution figure kept when next stem already has its own figure')

const LONG =
  'A circular coil of radius R and N turns has negligible resistance. As shown in the schematic figure, its two ends are connected to two wires and it is hanging by those wires with its plane being vertical. The wires are connected to a capacitor with charge Q through a switch. The coil is in a horizontal uniform magnetic field. '
const longSource = String.raw`Sol. displacement is 75 cm
![](${Q1SOL})
\item[4.] ${LONG}
![](${Q2STEM})
Sol. angular momentum.
`.replace('${LONG}', LONG)
const longKept = healCardSolutionFigures(
  {
    printedNumber: 3,
    questionNumber: 3,
    text: 'A block slides on a plank.',
    solution: `displacement is 75 cm\n![](${Q1SOL})`,
  },
  longSource,
  null,
)
assert.match(String(longKept.solution), /top_left_y=2046/, 'long next stem still keeps this solution figure')
console.log('PASS long next stem keeps the previous solution figure')

const smilesNext = String.raw`Sol. salt working
![](${Q1SOL})
\item[4.] Newman projections are shown below:
<smiles>CCO</smiles>
Sol. identical molecules.
`
const smilesKept = healCardSolutionFigures(
  {
    printedNumber: 3,
    questionNumber: 3,
    text: 'A salt gives a precipitate.',
    solution: `salt working\n![](${Q1SOL})`,
  },
  smilesNext,
  null,
)
assert.match(String(smilesKept.solution), /top_left_y=2046/, 'solution figure stays when the next stem already shows structures')
console.log('PASS solution figure kept when next stem shows structures')
