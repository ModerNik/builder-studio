import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DropdownMenu } from 'radix-ui'
import { describe, expect, it } from 'vitest'
import { Tip } from '@/shared/ui/common/Tip'
import { SegmentedControl, SegmentedControlItem } from './toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger, tooltipContentClassName } from './tooltip'

const withTip = (label: string, child: React.ReactElement): React.ReactElement =>
  React.createElement(
    Tip as React.ComponentType<{ label: string; children?: React.ReactElement }>,
    { label },
    child
  )

describe('TooltipTrigger', () => {
  it('preserves child control data-state when wrapped in Tip', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        SegmentedControl,
        { value: 'compare', 'aria-label': 'Build view' },
        withTip(
          '3D',
          React.createElement(SegmentedControlItem, { value: '3d', 'aria-label': '3D' })
        ),
        withTip(
          'Compare',
          React.createElement(SegmentedControlItem, { value: 'compare', 'aria-label': 'Compare' })
        )
      )
    )

    const buttons = html.match(/<button\b[^>]*>/g) ?? []
    expect(buttons).toHaveLength(2)
    expect(buttons[0]).toContain('aria-checked="false"')
    expect(buttons[0]).toContain('data-state="off"')
    expect(buttons[0]).toContain('data-slot="segmented-control-item"')
    expect(buttons[1]).toContain('aria-checked="true"')
    expect(buttons[1]).toContain('data-state="on"')
    expect(html).not.toContain('data-state="closed"')
  })

  it('preserves DropdownMenu.Trigger menu attributes when wrapped inside Tip', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        DropdownMenu.Root,
        null,
        withTip(
          'More screens',
          React.createElement(
            DropdownMenu.Trigger,
            { asChild: true },
            React.createElement('button', { type: 'button', 'aria-label': 'More screens' }, 'More')
          )
        )
      )
    )

    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-label="More screens"')
  })

  it('preserves an outer data-state passed to TooltipTrigger asChild', () => {
    const triggerProps = { asChild: true, 'data-state': 'open' } as React.ComponentProps<
      typeof TooltipTrigger
    >
    const html = renderToStaticMarkup(
      React.createElement(
        Tooltip,
        null,
        React.createElement(
          TooltipTrigger,
          triggerProps,
          React.createElement('button', { type: 'button' }, 'Menu')
        ),
        React.createElement(TooltipContent, null, 'More actions')
      )
    )

    expect(html).toContain('data-state="open"')
  })
})

describe('TooltipContent styling', () => {
  it('uses the theme-matched overlay surface instead of inverse polarity', () => {
    const classes = tooltipContentClassName.split(/\s+/)
    expect(classes).toContain('bg-surface-overlay')
    expect(classes).toContain('text-fg')
    expect(classes).toContain('border-border-default')
    expect(classes).toContain('shadow-md')
    expect(classes).not.toContain('bg-surface-inverse')
    expect(classes).not.toContain('text-fg-inverse')
  })
})
