import { useState, type ReactElement } from 'react'
import { Field } from '@/shared/ui/primitives/field'
import { TagInput } from '@/shared/ui/primitives/tag-input'
import { Guidance, Specimen, Specimens } from '../specimen'

export const meta = { group: 'Forms', title: 'Tag input' }

const USED = ['desert', 'garden', 'palace', 'palm trees', 'park', 'pyramid', 'temple']

function Demo({
  initial = [],
  typed = '',
  error,
  max
}: {
  initial?: string[]
  typed?: string
  error?: string
  max?: number
}): ReactElement {
  const [tags, setTags] = useState(initial)
  const [text, setText] = useState(typed)
  return (
    <Field label="Tags" error={error} className="w-full">
      <TagInput
        tags={tags}
        onTagsChange={setTags}
        text={text}
        onTextChange={setText}
        suggestions={USED}
        max={max}
      />
    </Field>
  )
}

export default function TagInputSection(): ReactElement {
  return (
    <div className="flex flex-col gap-6">
      <Specimens className="[&>figure]:w-80 [&>figure]:max-w-full">
        <Specimen label="empty (type “pa”)">
          <Demo />
        </Specimen>
        <Specimen label="with tags">
          <Demo initial={['pyramid', 'desert', 'palm trees']} />
        </Specimen>
        <Specimen label="error">
          <Demo
            initial={['pyramid']}
            typed="water#feature"
            error="Tags can only have letters, numbers, spaces and hyphens."
          />
        </Specimen>
        <Specimen label="full (3 of 3)">
          <Demo initial={['pyramid', 'desert', 'temple']} max={3} />
        </Specimen>
      </Specimens>
      <Guidance>
        Enter or a comma adds the marked suggestion, or the text as a new tag. Backspace in the
        empty field removes the last one. Use Combobox to choose one thing from a list.
      </Guidance>
    </div>
  )
}
