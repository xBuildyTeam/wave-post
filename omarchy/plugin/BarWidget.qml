import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// Read-only: reads Wave | Post's status file every 20 seconds and never
// writes anything. Private chat text, IP and relay addresses never reach
// the screen; chats are shown as a count only.
BarWidget {
  id: root
  moduleName: "xbuildy.wave-post"

  property var status: Model.empty()
  property real now: Math.floor(Date.now() / 1000)
  property bool popupOpen: false

  readonly property bool stale: Model.isStale(status, now)
  readonly property var shown: Model.barCount(status, now)
  readonly property bool routeOff: status.running && status.route === "off"
  readonly property bool showDot: !stale && status.drafts > 0
  readonly property bool hovered: mouseArea.containsMouse || popup.containsMouse

  function close() { popupOpen = false }

  function ageText(at) {
    var a = Model.age(at, root.now)
    return a[0] === "now" ? strings.t("age.now")
      : strings.t("age." + a[0]).arg(Commons.I18n.formatNumber(a[1]))
  }

  function badgeText(n) {
    return n > 99 ? Commons.I18n.formatNumber(99) + "+" : Commons.I18n.formatNumber(n)
  }

  implicitWidth: row.implicitWidth + Style.space(14)
  implicitHeight: barSize

  Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  FileView {
    id: statusFile
    path: Quickshell.env("HOME") + "/.config/io.oswave.post/cache-status.json"
    printErrors: false
    onLoaded: root.status = Model.parse(text(), strings.t("hidden"))
    onLoadFailed: root.status = Model.empty()
  }

  Timer {
    interval: 20000
    running: true
    repeat: true
    triggeredOnStart: true
    onTriggered: {
      root.now = Math.floor(Date.now() / 1000)
      statusFile.reload()
    }
  }

  // Hover opens the card; leaving both the widget and the card closes it,
  // after a moment so the pointer can cross the gap between them.
  Timer {
    id: hoverTimer
    interval: root.hovered ? 120 : 220
    onTriggered: root.popupOpen = root.hovered
  }
  onHoveredChanged: hoverTimer.restart()

  Row {
    id: row
    anchors.centerIn: parent
    spacing: Style.space(5)
    scale: mouseArea.pressed ? 0.9 : 1
    Behavior on scale {
      NumberAnimation { duration: Style.duration(160); easing.type: Easing.Bezier; easing.bezierCurve: Style.easeOut }
    }

    Text {
      id: label
      textFormat: Text.PlainText
      anchors.verticalCenter: parent.verticalCenter
      text: "w|p"
      color: root.bar ? root.bar.barForeground : Commons.Color.foreground
      opacity: root.routeOff || !root.status.running ? 0.45 : 1
      font.family: root.bar ? root.bar.fontFamily : Style.font.family
      font.pixelSize: Style.font.body
      font.bold: true
    }

    Rectangle {
      id: badge
      visible: root.shown.kind === "badge"
      anchors.verticalCenter: parent.verticalCenter
      height: badgeLabel.implicitHeight + Style.space(2)
      width: Math.max(height, badgeLabel.implicitWidth + Style.space(10))
      radius: height / 2
      color: Commons.Color.accent

      Text {
        id: badgeLabel
        textFormat: Text.PlainText
        anchors.centerIn: parent
        text: root.badgeText(root.shown.value)
        color: Commons.Color.background
        font.family: root.bar ? root.bar.fontFamily : Style.font.family
        font.pixelSize: Style.font.caption
        font.bold: true
      }
    }

    Text {
      visible: root.shown.kind === "following"
      textFormat: Text.PlainText
      anchors.verticalCenter: parent.verticalCenter
      text: root.badgeText(root.shown.value)
      color: root.bar ? root.bar.barForeground : Commons.Color.foreground
      opacity: 0.5
      font.family: root.bar ? root.bar.fontFamily : Style.font.family
      font.pixelSize: Style.font.bodySmall
    }

    Rectangle {
      visible: root.showDot
      anchors.verticalCenter: parent.verticalCenter
      width: Style.space(6)
      height: width
      radius: width / 2
      color: Commons.Color.accent
    }
  }

  MouseArea {
    id: mouseArea
    anchors.fill: parent
    hoverEnabled: true
    cursorShape: Qt.PointingHandCursor
    acceptedButtons: Qt.LeftButton
    onClicked: {
      root.popupOpen = false
      if (root.bar) root.bar.run("omarchy-launch-or-focus wave-post")
    }
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    triggerMode: "hover"
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(320))
    contentHeight: popup.fittedContentHeight(column.implicitHeight)

    Column {
      id: column
      width: parent.width
      spacing: Style.space(8)

      Text {
        textFormat: Text.PlainText
        text: strings.t("title")
        color: Commons.Color.popups.text
        font.family: Style.font.family
        font.pixelSize: Style.font.subtitle
        font.bold: true
      }

      Text {
        visible: !root.status.running
        width: parent.width
        textFormat: Text.PlainText
        text: strings.t("notRunning")
        color: Commons.Color.popups.text
        opacity: 0.6
        font.family: Style.font.family
        font.pixelSize: Style.font.body
        wrapMode: Text.Wrap
      }

      Text {
        visible: root.status.running
        width: parent.width
        textFormat: Text.PlainText
        text: [
          strings.tn("count.chats", root.status.chats).arg(Commons.I18n.formatNumber(root.status.chats)),
          strings.tn("count.mentions", root.status.mentions).arg(Commons.I18n.formatNumber(root.status.mentions)),
          strings.tn("count.following", root.status.following).arg(Commons.I18n.formatNumber(root.status.following)),
          strings.tn("count.drafts", root.status.drafts).arg(Commons.I18n.formatNumber(root.status.drafts))
        ].join("  ·  ")
        color: Commons.Color.popups.text
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
        wrapMode: Text.Wrap
      }

      Text {
        visible: root.status.running && root.stale
        width: parent.width
        textFormat: Text.PlainText
        text: strings.t("stale").arg(root.status.updated > 0 ? root.ageText(root.status.updated) : "—")
        color: Commons.Color.popups.text
        opacity: 0.6
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
      }

      Text {
        visible: root.routeOff
        width: parent.width
        textFormat: Text.PlainText
        text: strings.t("routeOff")
        color: Commons.Color.urgent
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
      }

      Rectangle {
        visible: root.status.running
        width: parent.width
        height: 1
        color: Commons.Color.popups.text
        opacity: 0.15
      }

      Text {
        visible: root.status.running && root.status.latest.length === 0
        textFormat: Text.PlainText
        text: strings.t("noPosts")
        color: Commons.Color.popups.text
        opacity: 0.6
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
      }

      Repeater {
        model: root.status.running ? root.status.latest : []

        Column {
          required property var modelData
          width: column.width
          spacing: Style.space(2)

          Item {
            width: parent.width
            height: authorText.implicitHeight

            Text {
              id: authorText
              anchors.left: parent.left
              width: parent.width - ageLabel.implicitWidth - Style.space(8)
              textFormat: Text.PlainText
              text: modelData.author
              color: Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.bodySmall
              font.bold: true
              elide: Text.ElideRight
            }

            Text {
              id: ageLabel
              anchors.right: parent.right
              textFormat: Text.PlainText
              text: modelData.at > 0 ? root.ageText(modelData.at) : ""
              color: Commons.Color.popups.text
              opacity: 0.55
              font.family: Style.font.family
              font.pixelSize: Style.font.caption
            }
          }

          Text {
            width: parent.width
            textFormat: Text.PlainText
            text: modelData.text
            color: Commons.Color.popups.text
            opacity: 0.85
            font.family: Style.font.family
            font.pixelSize: Style.font.bodySmall
            wrapMode: Text.Wrap
          }
        }
      }
    }
  }
}
