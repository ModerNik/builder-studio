import { useState, type ReactElement } from 'react'
import { PictureOrder, PictureTile, type Picture } from '@/shared/ui/data/Pictures'
import { sprite } from '../samples'
import { Guidance, Specimens } from '../specimen'

export const meta = { group: 'Data display', title: 'Picture tile and order' }

const COLORS = [
  ['#6f7178', '#85878d', '#5d5f66', '#9a9b9f'],
  ['#6c9f8a', '#5e8c7c', '#b4694c', '#8a5a44'],
  ['#c9b27c', '#b89d62', '#9a7f4a', '#ddc994']
]
const PICTURES: Picture[] = ['Front noon', 'Front sunset', 'Top terrace', 'Back night'].map(
  (label, i) => ({ id: label, label, src: sprite(COLORS[i % 3], i + 1) })
)

export default function PicturesSection(): ReactElement {
  const [chosen, setChosen] = useState(['Front sunset', 'Front noon', 'Top terrace'])
  const pictures = chosen.map((id) => PICTURES.find((p) => p.id === id)!)
  return (
    <div className="flex flex-col gap-6">
      <Specimens title="Order: drag, or use the menu on a picture">
        <div className="w-full max-w-2xl">
          <PictureOrder pictures={pictures} onChange={setChosen} />
        </div>
      </Specimens>
      <Specimens title="Tiles: up to 3 can be chosen">
        <div className="grid w-full max-w-2xl grid-cols-2 gap-2 sm:grid-cols-4">
          {PICTURES.map((p) => (
            <PictureTile
              key={p.id}
              picture={p}
              place={chosen.indexOf(p.id) + 1}
              disabled={chosen.length === 3 && !chosen.includes(p.id)}
              onToggle={() =>
                setChosen(
                  chosen.includes(p.id) ? chosen.filter((x) => x !== p.id) : [...chosen, p.id]
                )
              }
            />
          ))}
        </div>
      </Specimens>
      <Guidance>
        The first picture is the cover. When no more fit, the tiles that aren’t chosen are disabled;
        say why above them.
      </Guidance>
    </div>
  )
}
