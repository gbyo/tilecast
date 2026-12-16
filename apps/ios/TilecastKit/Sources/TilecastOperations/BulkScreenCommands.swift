import Foundation
import TilecastClient

public typealias BulkPreview = Components.Schemas.BulkPreview
public typealias BulkOperation = Components.Schemas.BulkOperation

/// One Player command for a set of screens the person selected, through
/// the Server's fleet bulk API. The Server previews the change first; the
/// person confirms the preview's counts; apply sends the confirmed change
/// count, and the Server refuses with `conflict` when the fleet no longer
/// matches. The client never sends one command per screen itself.
///
/// Apply has no idempotency key. After a failure that may have reached the
/// Server, the caller must not apply again on its own: it refreshes and lets
/// the person decide.
public struct BulkScreenCommands: Sendable {
    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    public init(session: NativeAuthSession) {
        client = session.makeClient()
    }

    public func preview(screenIDs: [String], commandType: String) async throws(OperationsError) -> BulkPreview {
        let output: Operations.PreviewBulkOperation.Output
        do {
            output = try await client.previewBulkOperation(
                body: .json(.init(screenIds: screenIDs, action: "send_command", commandType: commandType))
            )
        } catch {
            throw OperationsError(thrown: error)
        }
        switch output {
        case .ok(let ok):
            do { return try ok.body.json.data } catch { throw .unexpectedResponse }
        case .badRequest, .unprocessableContent: throw .invalid
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    /// Applies a confirmed preview. Returns nil when the Server applied it
    /// but answered in a form this client cannot read.
    public func apply(screenIDs: [String], commandType: String, expectedChangeCount: Int) async throws(OperationsError) -> BulkOperation? {
        let output: Operations.ApplyBulkOperation.Output
        do {
            output = try await client.applyBulkOperation(
                body: .json(.init(screenIds: screenIDs, action: "send_command", commandType: commandType,
                                  expectedChangeCount: expectedChangeCount))
            )
        } catch {
            let mapped = OperationsError(thrown: error)
            if mapped == .unexpectedResponse { return nil }
            throw mapped
        }
        switch output {
        case .ok(let ok): return try? ok.body.json.data
        case .badRequest, .unprocessableContent: throw .invalid
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .conflict: throw .conflict
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }
}
