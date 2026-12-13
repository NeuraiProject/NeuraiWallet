//
//  ReceiveInterfaceController.swift
//  BlueWalletWatch Extension
//
//  Created by Marcos Rodriguez on 3/12/19.

import WatchKit
import WatchConnectivity
import Foundation
import EFQRCode

class ReceiveInterfaceController: WKInterfaceController {

    static let identifier = "ReceiveInterfaceController"
    private var interfaceMode: ReceiveInterfaceMode = .QRCode
    @IBOutlet weak var addressLabel: WKInterfaceLabel!
    @IBOutlet weak var loadingIndicator: WKInterfaceGroup!
    @IBOutlet weak var imageInterface: WKInterfaceImage!
    private let userActivity: NSUserActivity = NSUserActivity(activityType: HandoffIdentifier.ReceiveOnchain.rawValue)

    override func willActivate() {
        super.willActivate()
        userActivity.title = HandOffTitle.ReceiveOnchain.rawValue
        userActivity.requiredUserInfoKeys = [HandOffUserInfoKey.ReceiveOnchain.rawValue]
        userActivity.isEligibleForHandoff = true
        update(userActivity)
    }

    override func awake(withContext context: Any?) {
        super.awake(withContext: context)
        guard let address = context as? String, !address.isEmpty else {
            pop()
            return
        }
        userActivity.userInfo = [HandOffUserInfoKey.ReceiveOnchain.rawValue: address]
        addressLabel.setText(address)
        generateQRCode(from: "xna:" + address)
        setupMenuItems()
    }

    private func generateQRCode(from content: String) {
        DispatchQueue.global(qos: .userInteractive).async {
          guard let cgImage = EFQRCode.generate(for: content) else { return }
            DispatchQueue.main.async {
                let image = UIImage(cgImage: cgImage)
                self.imageInterface.setImage(image)
                self.loadingIndicator.setHidden(true)
                self.updateView()
            }
        }
    }

    private func setupMenuItems() {
        clearAllMenuItems()
        addMenuItem(with: .shuffle, title: "Toggle View", action: #selector(toggleViewButtonPressed))
    }

    @IBAction @objc func toggleViewButtonPressed() {
        interfaceMode = interfaceMode == .QRCode ? .Address : .QRCode
        updateView()
    }

    private func updateView() {
        addressLabel.setHidden(interfaceMode != .Address)
        imageInterface.setHidden(interfaceMode != .QRCode)
    }

    override func didDeactivate() {
        super.didDeactivate()
        NotificationCenter.default.removeObserver(self)
        userActivity.invalidate()
    }
}

