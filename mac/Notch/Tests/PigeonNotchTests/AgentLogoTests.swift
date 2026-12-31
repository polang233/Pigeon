import AppKit
import Foundation
import SwiftUI
import Testing
@testable import PigeonNotch

// 每家都要有实际标志，并且画得出来。PIGEON_LOGO_SHEET 指定路径时另存一张总图，供人看
@MainActor
@Test func everyAgentHasARealLogo() throws {
    let kinds = AgentKind.allCases.filter { ![.unknown, .you].contains($0) }
    for kind in kinds { #expect(AgentMark.image(kind) != nil, "\(kind)") }
    #expect(AgentMark.image(.unknown) == nil && AgentMark.image(.you) == nil)
    let sheet = HStack(spacing: 12) { ForEach(kinds, id: \.self) { AgentLogo(agent: $0, size: 32) } }.padding(12).background(.black)
    let renderer = ImageRenderer(content: sheet)
    renderer.scale = 2
    let image = try #require(renderer.cgImage)
    if let path = ProcessInfo.processInfo.environment["PIGEON_LOGO_SHEET"] {
        try NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
    }
}
