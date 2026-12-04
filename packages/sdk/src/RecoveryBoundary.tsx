import { Component, type ReactNode } from 'react'

interface Props { capture(error: Error): void; fallback: ReactNode; children: ReactNode }

export class RecoveryBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: Error) { this.props.capture(error) }
  render() { return this.state.failed ? this.props.fallback : this.props.children }
}
